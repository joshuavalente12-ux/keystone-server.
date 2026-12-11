'use strict';

/**
 * Keystone Realms server: accounts, saved characters, the shared open world,
 * Wizard101-style card duels with summons, quests, cosmetics and player houses.
 *
 *  - All game rules live in createCore(), which has no dependencies, so it can be tested on its own.
 *  - start() wires the core to Express (login/character API + static files) and Socket.IO (live game).
 *  - Characters are stored in Postgres when DATABASE_URL is set, otherwise in data.json
 *    (data.json is wiped whenever a free Render server restarts, so use a database for real players).
 *
 * The live monitor (/monitor) and the old movement protocol still work.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const World = require('./world.js');

// ======================================================================= helpers
const rnd = (a, b) => a + Math.random() * (b - a);
const rndInt = (a, b) => Math.round(rnd(a, b));
const round2 = (v) => Math.round(v * 100) / 100;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
function cleanText(input, max) {
  if (typeof input !== 'string') return '';
  return input.replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function scrypt(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key.toString('hex')))));
}
function safeEqual(a, b) {
  const A = Buffer.from(a, 'hex'), Bf = Buffer.from(b, 'hex');
  return A.length === Bf.length && crypto.timingSafeEqual(A, Bf);
}

// ======================================================================= storage
/** JSON file storage. Fine for testing; resets when a free Render server restarts. */
class FileStore {
  constructor(file) { this.file = file; this.db = { accounts: {}, sessions: {}, characters: {} }; this.timer = null; }
  async init() {
    if (this.file && fs.existsSync(this.file)) {
      try { this.db = Object.assign(this.db, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) { console.error('data file unreadable, starting fresh'); }
    }
    return this;
  }
  _write() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; fs.writeFile(this.file, JSON.stringify(this.db), () => {}); }, 500);
  }
  async getAccount(u) { return this.db.accounts[u] || null; }
  async createAccount(a) {
    if (this.db.accounts[a.username]) return false;
    if (a.email && Object.values(this.db.accounts).some((x) => x.email === a.email)) return false;
    this.db.accounts[a.username] = a; this._write(); return true;
  }
  async findByEmail(email) { return Object.values(this.db.accounts).find((x) => x.email === email) || null; }
  async setPassword(u, salt, hash) { const a = this.db.accounts[u]; if (!a) return; a.salt = salt; a.hash = hash; this._write(); }
  async deleteSessionsFor(u) { for (const [t, v] of Object.entries(this.db.sessions)) if (v.username === u) delete this.db.sessions[t]; this._write(); }
  async saveSession(token, username, expires) { this.db.sessions[token] = { username, expires }; this._write(); }
  async getSession(token) { return this.db.sessions[token] || null; }
  async deleteSession(token) { delete this.db.sessions[token]; this._write(); }
  async getCharacter(u) { return this.db.characters[u] ? JSON.parse(JSON.stringify(this.db.characters[u])) : null; }
  async nameTaken(name) { const n = name.toLowerCase(); return Object.values(this.db.characters).some((c) => c.name.toLowerCase() === n); }
  async saveCharacter(u, data) { this.db.characters[u] = JSON.parse(JSON.stringify(data)); this._write(); }
  describe() { return this.file ? 'file (resets when the server restarts)' : 'memory'; }
}

/** Postgres storage. Characters survive restarts and redeploys. */
class PgStore {
  constructor(url) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(url);
    this.pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  }
  async init() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS accounts (username TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, created BIGINT NOT NULL)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires BIGINT NOT NULL)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS characters (username TEXT PRIMARY KEY, name TEXT NOT NULL, data JSONB NOT NULL, updated BIGINT NOT NULL)`);
    await this.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS characters_name_lower ON characters (lower(name))`);
    await this.pool.query(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email TEXT`);
    await this.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts (email) WHERE email IS NOT NULL`);
    return this;
  }
  async getAccount(u) { const r = await this.pool.query('SELECT * FROM accounts WHERE username=$1', [u]); return r.rows[0] || null; }
  async createAccount(a) {
    const r = await this.pool.query('INSERT INTO accounts (username, salt, hash, created, email) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING username', [a.username, a.salt, a.hash, a.created, a.email || null]);
    return r.rowCount === 1;
  }
  async findByEmail(email) { const r = await this.pool.query('SELECT * FROM accounts WHERE email=$1', [email]); return r.rows[0] || null; }
  async setPassword(u, salt, hash) { await this.pool.query('UPDATE accounts SET salt=$2, hash=$3 WHERE username=$1', [u, salt, hash]); }
  async deleteSessionsFor(u) { await this.pool.query('DELETE FROM sessions WHERE username=$1', [u]); }
  async saveSession(token, username, expires) { await this.pool.query('INSERT INTO sessions (token, username, expires) VALUES ($1,$2,$3) ON CONFLICT (token) DO UPDATE SET expires=$3', [token, username, expires]); }
  async getSession(token) { const r = await this.pool.query('SELECT username, expires FROM sessions WHERE token=$1', [token]); return r.rows[0] ? { username: r.rows[0].username, expires: Number(r.rows[0].expires) } : null; }
  async deleteSession(token) { await this.pool.query('DELETE FROM sessions WHERE token=$1', [token]); }
  async getCharacter(u) { const r = await this.pool.query('SELECT data FROM characters WHERE username=$1', [u]); return r.rows[0] ? r.rows[0].data : null; }
  async nameTaken(name) { const r = await this.pool.query('SELECT 1 FROM characters WHERE lower(name)=lower($1)', [name]); return r.rowCount > 0; }
  async saveCharacter(u, data) {
    await this.pool.query('INSERT INTO characters (username, name, data, updated) VALUES ($1,$2,$3,$4) ON CONFLICT (username) DO UPDATE SET name=$2, data=$3, updated=$4', [u, data.name, data, Date.now()]);
  }
  describe() { return 'postgres (permanent)'; }
}

// ======================================================================= game core
const OP = { UPDATE: 0, JOIN: 1, LEAVE: 2, CHAT: 3, MOB: 4, MOB_SPAWN: 5, MOB_GONE: 6, DUEL_OPEN: 7, DUEL_CLOSE: 8, LEVEL: 9, ZONE: 10, LOOK: 11 };
const TOWN_SPAWN = World.SPAWN;
const PLAN_MS = 30000;
const EVENT_MS = 1150;
const HAND_SIZE = 5;
const MAX_PIPS = 7;
const MAX_DUEL_PLAYERS = 4;
const SESSION_DAYS = 30;

function createCore(opts) {
  const store = opts.store;
  const transport = opts.transport; // { send(connId, event, data), broadcast(event, data), kick(connId), count() }
  const config = Object.assign({ maxPlayers: 60, tickMs: 100, maxSpeed: 22 }, opts.config || {});
  const now = opts.now || (() => Date.now());

  const players = new Map(); // connId -> player
  const byUser = new Map(); // username -> connId
  const mobs = new Map();
  const duels = new Map();
  const dirtyPlayers = new Set();
  const dirtyMobs = new Set();
  let pending = [];
  let nextPlayerId = 1, nextMobId = 1, nextDuelId = 1;
  let spectators = 0;
  const stats = { startedAt: now(), batchesSent: 0, lastBatchEntries: 0, lastBatchBytes: 0, lastFlushMs: 0, peakPlayers: 0, rejectedMoves: 0, rateLimitedUpdates: 0 };
  const counters = { outBytes: 0, batches: 0, updatesIn: 0, entries: 0 };
  const live = { uploadMbps: 0, perClientKBps: 0, batchesPerSec: 0, updatesInPerSec: 0, avgBatchEntries: 0, cpuPercent: 0, eventLoopLagMs: 0, eventLoopLagP99Ms: 0 };

  // --------------------------------------------------------------- accounts
  const USER_RE = /^[a-zA-Z0-9_]{3,16}$/;
  async function newSession(username) {
    const token = crypto.randomBytes(24).toString('hex');
    await store.saveSession(token, username, now() + SESSION_DAYS * 864e5);
    return token;
  }
  const EMAIL_RE = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[a-zA-Z]{2,24}$/;
  const resets = new Map(); // sha256(reset token) -> { username, expires }
  const RESET_MS = 60 * 60 * 1000;
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  async function register(body) {
    const username = String((body && body.username) || '').trim();
    const email = String((body && body.email) || '').trim().toLowerCase();
    const password = String((body && body.password) || '');
    if (!EMAIL_RE.test(email) || email.length > 200) return { error: 'Enter a real email address. It is used to reset your password.' };
    if (!USER_RE.test(username)) return { error: 'Usernames are 3 to 16 letters, numbers or underscores.' };
    if (password.length < 6 || password.length > 100) return { error: 'Passwords need at least 6 characters.' };
    const u = username.toLowerCase();
    if (await store.findByEmail(email)) return { error: 'That email already has an account. Log in, or use Forgot password.' };
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await scrypt(password, salt);
    const ok = await store.createAccount({ username: u, email, salt, hash, created: now() });
    if (!ok) return { error: 'That username is taken.' };
    return { token: await newSession(u), username: u, character: null };
  }
  async function login(body) {
    const id = String((body && body.username) || '').trim().toLowerCase();
    const password = String((body && body.password) || '');
    const acc = id.includes('@') ? await store.findByEmail(id) : await store.getAccount(id);
    if (!acc) return { error: 'Wrong username, email or password.' };
    const hash = await scrypt(password, acc.salt);
    if (!safeEqual(hash, acc.hash)) return { error: 'Wrong username, email or password.' };
    const u = acc.username;
    const character = await store.getCharacter(u);
    return { token: await newSession(u), username: u, character };
  }
  /** Email a one-hour reset link. Always answers the same way so nobody can test which emails have accounts. */
  async function forgot(body) {
    const email = String((body && body.email) || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return { error: 'Enter the email you signed up with.' };
    if (!opts.mailer) return { error: 'Password reset email is not set up on this server yet. Ask the Keystone Arcade admin.' };
    const sent = { ok: true, message: 'If that email has an account, a reset link is on its way. Check your inbox (and spam).' };
    const acc = await store.findByEmail(email);
    if (!acc) return sent;
    const token = crypto.randomBytes(24).toString('hex');
    for (const [k, v] of resets) if (v.username === acc.username || v.expires < now()) resets.delete(k);
    resets.set(sha(token), { username: acc.username, expires: now() + RESET_MS });
    const base = (config.publicUrl || 'https://keystone-server-o2ez.onrender.com/').replace(/\/?$/, '/');
    const link = `${base}?reset=${token}`;
    try {
      await opts.mailer({
        to: email,
        subject: 'Reset your Keystone Realms password',
        text: `Hello ${acc.username},\n\nSomeone (hopefully you) asked to reset the password for your Keystone Realms account.\n\nSet a new password here (the link works for 1 hour):\n${link}\n\nIf you didn't ask for this, you can ignore this email. Your password won't change.\n\n- Keystone Realms`,
        html: `<div style="font-family:Georgia,serif;max-width:520px;margin:auto;padding:24px;background:#f5ead2;color:#2b1e14;border-radius:10px">
<h1 style="font-weight:normal;margin:0 0 12px">Keystone Realms</h1>
<p>Hello <b>${acc.username}</b>,</p>
<p>Someone (hopefully you) asked to reset the password for your Keystone Realms account.</p>
<p style="text-align:center;margin:26px 0"><a href="${link}" style="background:#e8823a;color:#1b0f06;padding:12px 22px;border-radius:8px;text-decoration:none;font-size:18px">Set a new password</a></p>
<p style="font-size:14px">This link works for 1 hour. If you didn't ask for this, ignore this email and your password won't change.</p>
<p style="font-size:14px">- Keystone Realms</p></div>`,
      });
    } catch (e) {
      console.error('reset email failed:', e.message);
      return { error: 'Could not send the email right now. Try again in a few minutes.' };
    }
    return sent;
  }
  async function resetPassword(body) {
    const token = String((body && body.token) || '');
    const password = String((body && body.password) || '');
    const r = resets.get(sha(token));
    if (!r || r.expires < now()) return { error: 'This reset link has expired or was already used. Ask for a new one.' };
    if (password.length < 6 || password.length > 100) return { error: 'Passwords need at least 6 characters.' };
    resets.delete(sha(token));
    const salt = crypto.randomBytes(16).toString('hex');
    await store.setPassword(r.username, salt, await scrypt(password, salt));
    await store.deleteSessionsFor(r.username); // log out everywhere else
    return { token: await newSession(r.username), username: r.username, character: await store.getCharacter(r.username) };
  }
  async function verify(token) {
    if (typeof token !== 'string' || token.length < 20) return null;
    const s = await store.getSession(token);
    if (!s || s.expires < now()) return null;
    return s.username;
  }
  async function logout(token) { if (typeof token === 'string') await store.deleteSession(token); return { ok: true }; }
  async function me(token) {
    const u = await verify(token);
    if (!u) return { error: 'Please log in again.' };
    return { username: u, character: await store.getCharacter(u) };
  }
  async function createCharacter(token, body) {
    const u = await verify(token);
    if (!u) return { error: 'Please log in again.' };
    if (await store.getCharacter(u)) return { error: 'This account already has a character.' };
    const name = cleanText(body && body.name, 16);
    if (!/^[A-Za-z][A-Za-z '\-]{2,15}$/.test(name)) return { error: 'Names are 3 to 16 letters (spaces, hyphens and apostrophes are fine).' };
    if (await store.nameTaken(name)) return { error: 'Another wizard already has that name.' };
    const school = World.SCHOOLS[body && body.school] ? body.school : 'ember';
    const look = World.defaultLook(school);
    if (body && World.DYES.includes(body.robeColor)) look.robeColor = body.robeColor;
    if (body && ['hat_pointed', 'hat_hood', 'hat_none'].includes(body.hat)) look.hat = body.hat;
    const ch = {
      name, school, level: 1, xp: 0, gold: 30, ap: 0, hp: World.maxHp(1), hasBook: false, faction: '',
      team: [], archive: [], uid: 1, quests: { main1: { step: 0, n: 0 } }, done: {}, taken: {}, seen: {},
      x: TOWN_SPAWN.x, z: TOWN_SPAWN.z, wins: 0, binds: 0, created: now(),
      look, wardrobe: Object.keys(World.COSMETICS).filter((k) => World.COSMETICS[k].starter),
      house: { type: 'cottage', owned: ['cottage'], items: [] }, furniture: { bed: 1, table: 1, chair: 2, rug: 1, lantern: 1 },
    };
    await store.saveCharacter(u, ch);
    return { character: ch };
  }

  // --------------------------------------------------------------- characters in play
  function fixCharacter(ch) {
    ch.look = Object.assign(World.defaultLook(ch.school), ch.look || {});
    ch.wardrobe = ch.wardrobe || [];
    for (const k of Object.keys(World.COSMETICS)) if (World.COSMETICS[k].starter && !ch.wardrobe.includes(k)) ch.wardrobe.push(k);
    ch.shrines = (ch.shrines || ['hearth']).filter((k) => World.OBJECTS[k] && World.OBJECTS[k].wayshrine);
    if (!ch.shrines.includes('hearth')) ch.shrines.unshift('hearth');
    ch.house = ch.house || { type: 'cottage', owned: ['cottage'], items: [] };
    ch.furniture = ch.furniture || {};
    ch.quests = ch.quests || {}; ch.done = ch.done || {}; ch.taken = ch.taken || {}; ch.seen = ch.seen || {};
    // Characters who finished Chapter I before the story continued pick it up now.
    if ((ch.done.free1 || ch.done.ink1) && !Object.keys(World.QUESTS).some((k) => k.startsWith('story') && (ch.quests[k] || ch.done[k]))) ch.quests.story2 = { step: 0, n: 0 };
    ch.team = ch.team || []; ch.archive = ch.archive || [];
    ch.hp = Math.min(ch.hp == null ? World.maxHp(ch.level) : ch.hp, World.maxHp(ch.level));
    if (ch.hp <= 0) ch.hp = Math.round(World.maxHp(ch.level) * 0.5);
    if (!World.walkable(ch.x, ch.z)) { ch.x = TOWN_SPAWN.x; ch.z = TOWN_SPAWN.z; }
    return ch;
  }
  function joinTuple(p) {
    const ch = p.ch;
    return [p.id, ch.name, round2(p.x), round2(p.z), p.dir, p.anim, ch.look.robeColor, ch.level, ch.look, p.zone, ch.school];
  }
  function sendChar(p) { transport.send(p.connId, 'character', p.ch); }
  function toast(p, text) { transport.send(p.connId, 'toast', { text }); }
  function markSave(p) { p.saveDue = now() + 3000; }
  async function saveNow(p) {
    p.saveDue = 0;
    const ch = p.ch;
    if (p.zone === 'world') { ch.x = round2(p.x); ch.z = round2(p.z); } else if (p.worldPos) { ch.x = p.worldPos.x; ch.z = p.worldPos.z; }
    try { await store.saveCharacter(p.username, ch); } catch (e) { console.error('save failed for', p.username, e.message); }
  }
  function changed(p) { sendChar(p); markSave(p); }

  function snapshotPlayers() { const out = []; for (const p of players.values()) out.push(joinTuple(p)); return out; }
  function snapshotMobs() { const out = []; for (const m of mobs.values()) if (m.alive) out.push([m.id, m.sp, round2(m.x), round2(m.z), round2(m.dir), m.lvl]); return out; }
  function snapshotDuels() { const out = []; for (const d of duels.values()) if (!d.over) out.push([d.id, round2(d.cx), round2(d.cz), round2(d.dx), round2(d.dz), d.mobId]); return out; }

  async function connect(connId, username) {
    if (players.size >= config.maxPlayers) return { error: 'The realm is full right now. Try again soon.' };
    if (byUser.has(username)) {
      const old = byUser.get(username);
      await disconnect(old);
      transport.kick(old);
    }
    const raw = await store.getCharacter(username);
    if (!raw) return { error: 'Create a character first.' };
    const ch = fixCharacter(raw);
    // Everyone, new or returning, appears in Emberhollow square by the summoning circle.
    ch.x = round2(TOWN_SPAWN.x + rnd(-2.5, 2.5)); ch.z = round2(TOWN_SPAWN.z + rnd(-1, 1));
    const t = now();
    const p = {
      connId, username, id: nextPlayerId++, ch, x: ch.x, z: ch.z, dir: 0, anim: 0, zone: 'world', worldPos: null,
      tokens: 20, lastRefill: t, moveBudget: config.maxSpeed * 0.6, lastBudgetAt: t, lastCorrectionAt: 0,
      chatTimes: [], duelId: null, cool: 0, saveDue: 0, pendingChoice: null, bindOffer: null, visiting: null,
    };
    players.set(connId, p);
    byUser.set(username, connId);
    if (players.size > stats.peakPlayers) stats.peakPlayers = players.size;
    pending.push([OP.JOIN, ...joinTuple(p)]);
    return {
      selfId: p.id, serverTime: t, tickMs: config.tickMs, maxSpeed: config.maxSpeed,
      world: { minX: -World.BOUNDS.x, minZ: -World.BOUNDS.z, width: World.BOUNDS.x * 2, height: World.BOUNDS.z * 2 },
      character: ch, players: snapshotPlayers(), mobs: snapshotMobs(), duels: snapshotDuels(),
    };
  }
  function spectate() {
    spectators++;
    return { selfId: 0, serverTime: now(), tickMs: config.tickMs, maxSpeed: config.maxSpeed,
      world: { minX: -World.BOUNDS.x, minZ: -World.BOUNDS.z, width: World.BOUNDS.x * 2, height: World.BOUNDS.z * 2 }, players: snapshotPlayers(), mobs: snapshotMobs(), duels: snapshotDuels() };
  }
  function unspectate() { spectators = Math.max(0, spectators - 1); }

  async function disconnect(connId) {
    const p = players.get(connId);
    if (!p) return;
    if (p.duelId) leaveDuel(p, 'fled');
    if (p.bindOffer) p.bindOffer = null;
    // Anyone visiting this player's house goes home
    for (const q of players.values()) if (q !== p && q.zone === 'house:' + p.username) leaveHouse(q);
    players.delete(connId);
    if (byUser.get(p.username) === connId) byUser.delete(p.username);
    dirtyPlayers.delete(p);
    pending.push([OP.LEAVE, p.id]);
    await saveNow(p);
  }

  // --------------------------------------------------------------- movement + chat
  function onMove(p, data) {
    if (!Array.isArray(data) || data.length < 4 || p.duelId) return;
    const t = now();
    p.tokens = Math.min(20, p.tokens + ((t - p.lastRefill) * 20) / 1000);
    p.lastRefill = t;
    if (p.tokens < 1) { stats.rateLimitedUpdates++; return; }
    p.tokens -= 1;
    let x = Number(data[0]), z = Number(data[1]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (p.zone === 'world') {
      const r = Math.hypot(x, z);
      if (r > World.RIM - 6) { x *= (World.RIM - 6) / r; z *= (World.RIM - 6) / r; }
    } else {
      const h = World.HOUSES[houseOf(p).type];
      x = World.clamp(x, -h.w / 2 + 0.4, h.w / 2 - 0.4);
      z = World.clamp(z, -h.d / 2 + 0.4, h.d / 2 - 0.4);
    }
    const cap = config.maxSpeed * 0.6;
    p.moveBudget = Math.min(cap, p.moveBudget + (config.maxSpeed * 1.25 * (t - p.lastBudgetAt)) / 1000);
    p.lastBudgetAt = t;
    const dist = Math.hypot(x - p.x, z - p.z);
    if (dist > p.moveBudget + 2) {
      stats.rejectedMoves++;
      if (t - p.lastCorrectionAt > 500) { p.lastCorrectionAt = t; transport.send(p.connId, 'correction', [p.x, p.z]); }
      return;
    }
    p.moveBudget -= dist;
    p.x = round2(x); p.z = round2(z);
    const d = Number(data[2]);
    p.dir = Number.isFinite(d) ? ((Math.round(d) % 360) + 360) % 360 : p.dir;
    const a = Number(data[3]);
    p.anim = Number.isInteger(a) && a >= 0 && a <= 255 ? a : 0;
    dirtyPlayers.add(p);
    counters.updatesIn++;
  }
  function teleport(p, x, z, zone) {
    p.x = x; p.z = z;
    p.moveBudget = config.maxSpeed * 0.6; p.lastBudgetAt = now();
    if (zone && zone !== p.zone) { p.zone = zone; pending.push([OP.ZONE, p.id, zone]); }
    dirtyPlayers.add(p);
    transport.send(p.connId, 'teleport', { x, z, zone: p.zone });
  }
  function onChat(p, text) {
    const t = now();
    p.chatTimes = p.chatTimes.filter((ts) => t - ts < 5000);
    if (p.chatTimes.length >= 5) return;
    const clean = cleanText(text, 140);
    if (!clean) return;
    p.chatTimes.push(t);
    pending.push([OP.CHAT, p.id, clean]);
  }
  const near = (p, x, z, r) => p.zone === 'world' && Math.hypot(p.x - x, p.z - z) <= r;

  // --------------------------------------------------------------- progression
  function addXp(p, n) {
    const ch = p.ch;
    ch.xp += n;
    let leveled = false;
    while (ch.level < World.MAX_LEVEL && ch.xp >= World.xpToNext(ch.level)) {
      ch.xp -= World.xpToNext(ch.level);
      ch.level++;
      leveled = true;
    }
    if (leveled) {
      ch.hp = World.maxHp(ch.level);
      pending.push([OP.LEVEL, p.id, ch.level]);
      const newCards = Object.values(World.CARDS).filter((c) => c.school === ch.school && c.lvl === ch.level).map((c) => c.name);
      toast(p, `Level ${ch.level}!` + (newCards.length ? ` New spell: ${newCards.join(', ')}.` : ''));
    }
  }
  function giveCosmetic(p, id) {
    if (!World.COSMETICS[id] || p.ch.wardrobe.includes(id)) return false;
    p.ch.wardrobe.push(id);
    toast(p, `New look unlocked: ${World.COSMETICS[id].name}. Open your Book to wear it.`);
    return true;
  }
  function giveFurniture(p, id, n = 1) { p.ch.furniture[id] = (p.ch.furniture[id] || 0) + n; }

  // --------------------------------------------------------------- quests
  const Q = World.QUESTS;
  function stepOf(ch, qid) { const st = ch.quests[qid]; return st ? Q[qid].steps[st.step] : null; }
  function startQuest(p, qid) {
    if (p.ch.quests[qid] || p.ch.done[qid]) return;
    p.ch.quests[qid] = { step: 0, n: 0 };
    const q = Q[qid];
    if (q.chapter) {
      const reg = World.REGION[q.region];
      transport.send(p.connId, 'chapter', { title: q.title, lines: [`The Archivist's trail leads to ${reg.name}.`, q.steps[0].text, `Monsters there are level ${reg.lv[0]}-${reg.lv[1]}.`] });
    } else toast(p, `New quest: ${q.title}`);
  }
  function advance(p, qid) {
    const st = p.ch.quests[qid];
    st.step++; st.n = 0;
    if (st.step >= Q[qid].steps.length) return completeQuest(p, qid);
    toast(p, `${Q[qid].title}: ${Q[qid].steps[st.step].text}`);
  }
  function completeQuest(p, qid) {
    const q = Q[qid], r = q.reward || {};
    delete p.ch.quests[qid];
    p.ch.done[qid] = true;
    p.ch.gold += r.gold || 0;
    toast(p, `Quest complete: ${q.title}. +${r.xp || 0} XP, +${r.gold || 0} gold`);
    if (r.cosmetic) giveCosmetic(p, r.cosmetic);
    if (r.furniture) { giveFurniture(p, r.furniture); toast(p, `New furniture: ${World.FURNITURE[r.furniture].name}.`); }
    addXp(p, r.xp || 0);
    if (q.next) startQuest(p, q.next);
    else if (q.chapter) transport.send(p.connId, 'chapter', { title: 'Book One Complete', lines: ['The Archivist is unwritten. The sky over the land is whole again.', 'You earned the Gossamer Wings. Keep exploring: every bounty, wayshrine and summon is still out there.'], final: true });
  }
  /** A quest step that asks you to touch this object (a wayshrine, a sigil...). */
  function questInteract(p, id) {
    for (const qid of Object.keys(p.ch.quests)) {
      const step = stepOf(p.ch, qid);
      if (step && step.type === 'interact' && step.obj === id && qid !== 'main1') advance(p, qid);
    }
  }
  function questEvent(p, ev) {
    for (const qid of Object.keys(p.ch.quests)) {
      const step = stepOf(p.ch, qid);
      if (!step || step.type !== 'event') continue;
      const match = step.event === ev || (step.event === 'win:any' && ev.startsWith('win:'));
      if (!match) continue;
      const st = p.ch.quests[qid];
      st.n++;
      if (st.n >= step.count) advance(p, qid);
      else toast(p, `${Q[qid].title}: ${st.n}/${step.count}`);
    }
  }

  // --------------------------------------------------------------- dialogue
  const L = (who, text, villain) => ({ who, text, villain: !!villain });
  function openDialog(p, npc, lines, choices) {
    p.pendingChoice = choices ? { npc, values: choices.map((c) => c.value) } : null;
    transport.send(p.connId, 'dialog', { npc, lines, choices: choices || null });
  }
  function onTalk(p, data) {
    const id = data && data.npc;
    const npc = World.NPCS[id];
    if (!npc || !near(p, npc.x, npc.z, 7) || p.duelId) return;
    const ch = p.ch;
    if (id === 'maren' && ch.faction === 'free') return openDialog(p, id, [L('', 'Maren is gone. Her place by the summoning circle is still warm.')]);
    if (npc.faction && ch.faction !== npc.faction) return openDialog(p, id, [L(npc.name, 'Move along, traveller. Free Wizards business.')]);

    // 1. Quest steps that need this person
    for (const qid of Object.keys(ch.quests)) {
      const step = stepOf(ch, qid);
      if (!step || step.npc !== id) continue;
      if (step.type === 'talk') {
        const said = step.say ? [...step.say, ...((step.sayBy && step.sayBy[ch.faction]) || [])] : null;
        const lines = said ? said.map((t) => (t.startsWith('* ') ? L('', t.slice(2)) : L(npc.name, t)))
          : TURN_IN[qid] ? TURN_IN[qid](ch) : Q[qid].thanks ? Q[qid].thanks.map((t) => L(npc.name, t)) : [L(npc.name, 'Well done.')];
        openDialog(p, id, lines);
        advance(p, qid);
        return changed(p);
      }
      if (step.type === 'choose' && qid === 'main1') {
        return openDialog(p, id, [
          L('Elder Maren', 'Two pages written already. You learn faster than I did.'),
          L('Elder Maren', 'I am sorry, child. I did not send you for the vale. The Archivist promised to give my magic back, if I brought him a woken Book.'),
          L('Elder Maren', 'Give it to me. Join the Inkbound with me, and he will let you keep your summons. Refuse, and the Free Wizards are all you will have left.'),
        ], [
          { label: 'Refuse. Keep the Book and join the Free Wizards.', value: 'faction:free' },
          { label: 'Take her hand. Join the Inkbound.', value: 'faction:inkbound' },
        ]);
      }
    }
    // 2. Offer a quest this person gives
    for (const [qid, q] of Object.entries(Q)) {
      if (q.giver !== id || q.main || ch.quests[qid] || ch.done[qid]) continue;
      if (q.faction && q.faction !== ch.faction) continue;
      if (q.needBook && !ch.hasBook) continue;
      const offer = OFFERS[qid] || (q.offer && q.offer.map((t) => L(npc.name, t)));
      if (!offer) continue;
      return openDialog(p, id, offer, [{ label: 'I will do it.', value: 'accept:' + qid }, { label: 'Not now.', value: 'no' }]);
    }
    // 3. Shops and small talk
    if (id === 'vesk') return openDialog(p, id, [L('Vesk the Smith', ch.hasBook ? '"No questions, no Archivist. Gold only."' : '"No Book? Then you\'ve nothing I want. Look around anyway."')], [{ label: 'Show me your wares.', value: 'shop:vesk' }, { label: 'Goodbye.', value: 'no' }]);
    if (id === 'pell') return openDialog(p, id, [L('Pell the Tailor', 'A wizard is judged by the hat first and the spells second. Let us fix the hat.')], [{ label: 'Show me hats and robes.', value: 'shop:pell' }, { label: 'Goodbye.', value: 'no' }]);
    if (id === 'brann') return openDialog(p, id, [L('Brann the Carpenter', 'Every wizard needs a roof. Your Hearthdoor by the west wall takes you home. I sell the furniture, and bigger houses for those with the gold.')], [{ label: 'Show me furniture and houses.', value: 'shop:brann' }, { label: 'Goodbye.', value: 'no' }]);
    return openDialog(p, id, IDLE[id] ? IDLE[id](ch) : [L(npc.name, 'Safe travels.')]);
  }
  const OFFERS = {
    moss: [L('Guard Tomas', 'Mosslings again. They roll onto the road and trip the carts.'), L('Guard Tomas', 'Clear four of them and come tell me.')],
    spheres: [L('Vesk the Smith', 'See those glowing spheres around the vale? AP spheres. Raw magic.'), L('Vesk the Smith', 'Find three and show me. I\'ll pay for the trouble, and you keep them.')],
    wyrm: [L('Oda the Fisher', 'Something big moves under Glasswater. The Vale Wyrm. Nobody fishes here anymore.'), L('Oda the Fisher', 'It is too strong for one wizard. Find friends, then send it back to the deep.')],
  };
  const TURN_IN = {
    main1: () => [
      L('Elder Maren', 'Awake at last. You have no magic in you yet, child. Nobody in this vale does, not since the Archivist took the Books.'),
      L('Elder Maren', 'But one Book was hidden from him. The Book of Summoning sleeps in the Sunken Shrine, north along the old road.'),
      L('Elder Maren', 'Bring it back here. The wild monsters will ignore you until it wakes. After that, they will not.'),
    ],
    moss: () => [L('Guard Tomas', 'Road\'s clear. The carters will be glad. Here, take this cap. Mossling wool, believe it or not.')],
    spheres: () => [L('Vesk the Smith', 'Three of them, and still humming. Here\'s your coin. Spend those spheres in your Book.')],
    wyrm: () => [L('Oda the Fisher', 'The lake is quiet. Take the stag that waits by my hut; it has carried me for years and wants a younger rider.')],
    free1: () => [L('Captain Ilsa', 'Three Shades unwritten. The Archivist will feel that. Welcome to the Free Wizards, properly this time.')],
    ink1: () => [L('Elder Maren', 'The Archivist is pleased. Keep your Book open, little reader. He is watching your pages.')],
  };
  const IDLE = {
    maren: (ch) => ch.faction === 'inkbound' ? [L('Elder Maren', 'Keep your Book open, little reader.')] : ch.quests.main1 && ch.quests.main1.step === 1
      ? [L('Elder Maren', 'The Shrine is north. Follow the old road and the light.')]
      : [L('Elder Maren', 'A Book with one page is a lonely thing. Win a few duels, then Bind a wild monster.')],
    tomas: (ch) => [L('Guard Tomas', ch.hasBook ? 'Stay on the road after dark.' : 'You\'ll want a Book before you go picking fights, friend.')],
    oda: (ch) => [L('Oda the Fisher', ch.done.wyrm ? 'Fish are biting again, thanks to you.' : 'Mind the water. Something lives in it.')],
    ilsa: () => [L('Captain Ilsa', 'Every Shade you unwrite is one less page for the Archivist.')],
  };

  function onDialogChoice(p, data) {
    const pc = p.pendingChoice;
    const value = data && data.value;
    p.pendingChoice = null;
    if (!pc || !pc.values.includes(value)) return;
    const ch = p.ch;
    if (value.startsWith('accept:')) { startQuest(p, value.slice(7)); return changed(p); }
    if (value.startsWith('shop:')) return transport.send(p.connId, 'open_shop', { shop: value.slice(5) });
    if (value.startsWith('faction:')) {
      const step = stepOf(ch, 'main1');
      if (!step || step.type !== 'choose') return;
      ch.faction = value.slice(8);
      if (ch.faction === 'free') {
        openDialog(p, 'maren', [L('Elder Maren', 'Then he will take it from you himself.'), L('', 'Maren steps into the smoke and is gone. By the summoning circle, Captain Ilsa of the Free Wizards is waiting for you.')]);
        transport.send(p.connId, 'chapter', { faction: 'free' });
      } else {
        openDialog(p, 'maren', [L('Elder Maren', 'Wise. Wear this.'), L('', 'She presses a seal of wet ink into the cover of your Book. The Inkbound Shades will no longer hunt you. The Free Wizards will.')]);
        transport.send(p.connId, 'chapter', { faction: 'inkbound' });
      }
      advance(p, 'main1');
      startQuest(p, ch.faction === 'free' ? 'free1' : 'ink1');
      return changed(p);
    }
  }

  // --------------------------------------------------------------- fast travel
  function onTravel(p, data) {
    const id = data && data.id, to = World.OBJECTS[id];
    if (!to || !to.wayshrine || p.duelId || p.zone !== 'world' || !p.ch.shrines.includes(id)) return;
    // You can only set off from a wayshrine you are standing at.
    const at = World.WAYSHRINES.some((k) => { const o = World.OBJECTS[k]; return near(p, o.x, o.z, o.r + 3); });
    if (!at) return toast(p, 'Stand at a wayshrine to travel.');
    let x = to.x, z = to.z + 6;
    for (let i = 0; i < 12 && !World.walkable(x, z); i++) { const a = i * 0.52; x = to.x + Math.sin(a) * 6; z = to.z + Math.cos(a) * 6; }
    p.cool = now() + 3000; // a moment's grace before monsters notice you
    teleport(p, round2(x), round2(z));
    toast(p, `You step through the wayshrine to ${to.travelName || to.name.replace(' Wayshrine', '')}.`);
    markSave(p);
  }

  // --------------------------------------------------------------- world objects
  function onInteract(p, data) {
    const id = data && data.id;
    const obj = World.OBJECTS[id];
    if (!obj || p.duelId || !near(p, obj.x, obj.z, obj.r + 3)) return;
    const ch = p.ch;
    if (id === 'shrine_book') {
      const step = stepOf(ch, 'main1');
      if (!step || step.obj !== 'shrine_book') return openDialog(p, id, [L('', ch.hasBook ? 'The pedestal is empty. Your Book hums at your side.' : 'A cold stone pedestal.')]);
      ch.hasBook = true;
      const starter = World.STARTERS[ch.school] || World.STARTERS.ember, ssp = World.SPECIES[starter.sp];
      const kit = { uid: ch.uid++, sp: starter.sp, up: { vigor: 0, fang: 0 }, hc: false };
      ch.team.push(kit);
      ch.seen[starter.sp] = true;
      openDialog(p, id, [
        L('The Book of Summoning', `A new reader. Then let the first page answer. And let your ${World.SCHOOLS[ch.school].name} magic wake.`),
        L('', `${starter.intro} ${ssp.name}, rank ${ssp.rank}, is bound to you. Your spell cards flare to life.`),
        L('The Book of Summoning', 'Walk into a wild monster to start a duel. Each round, pick one card. Spells cost pips; you gain a pip every round. Summon cards call your bound monsters to fight beside you.'),
        L('The Archivist', 'Another Book wakes in the Hollow Vale. How thoughtful of you to dig it up for me.', true),
        L('The Archivist', 'Keep it warm, little reader. My Inkbound will collect it soon.', true),
      ]);
      advance(p, 'main1');
      return changed(p);
    }
    if (obj.wayshrine) {
      ch.hp = World.maxHp(ch.level);
      const fresh = !ch.shrines.includes(id);
      if (fresh) ch.shrines.push(id);
      questInteract(p, id);
      toast(p, fresh ? `Wayshrine found: ${obj.travelName || obj.name}. You can travel here from any wayshrine. Fully healed.` : id === 'hearth' ? 'You rest in the glow of the summoning circle. Fully healed.' : 'The wayshrine hums. Fully healed.');
      transport.send(p.connId, 'open_travel', { here: id, list: ch.shrines });
      return changed(p);
    }
    if (id === 'sleeper') {
      ch.seen.sleeper = true;
      openDialog(p, id, [L('The Sleeper of the Vale', 'Rank S. A colossus of stone and old magic, asleep since before the Books were written.'), L('', 'The runes on its back pulse once as you approach, then go still. It does not wake for you. Not yet.')]);
      return changed(p);
    }
    if (id === 'housedoor') return enterHouse(p, p.username);
    if (obj.sigil) {
      if (ch.taken[id]) return;
      ch.taken[id] = true;
      toast(p, `Sigil stone claimed. You can now bring ${World.slots(ch)} summons.`);
      return changed(p);
    }
  }
  function onPickup(p, data) {
    const sp = World.SPHERES.find((s) => s.id === (data && data.id));
    if (!sp || p.ch.taken[sp.id] || !near(p, sp.x, sp.z, 4)) return;
    p.ch.taken[sp.id] = true;
    p.ch.ap++;
    toast(p, '+1 AP sphere. Spend it in your Book.');
    questEvent(p, 'sphere');
    changed(p);
  }

  // --------------------------------------------------------------- shops, wardrobe, summons
  function onShopBuy(p, data) {
    const item = World.SHOP.find((s) => s.id === (data && data.item));
    if (!item || p.duelId || !near(p, World.NPCS.vesk.x, World.NPCS.vesk.z, 9)) return;
    const ch = p.ch;
    if (ch.gold < item.cost || (item.once && ch.taken[item.once])) return;
    if (item.id === 'sigil' && World.slots(ch) >= World.MAX_SLOTS) return;
    ch.gold -= item.cost;
    if (item.id === 'ap') ch.ap++;
    if (item.id === 'tonic') ch.hp = World.maxHp(ch.level);
    if (item.once) ch.taken[item.once] = true;
    toast(p, `Bought: ${item.name}.`);
    changed(p);
  }
  function onBuyCosmetic(p, data) {
    const id = data && data.id, c = World.COSMETICS[id];
    if (!c || !c.cost || p.ch.wardrobe.includes(id) || p.ch.gold < c.cost || !near(p, World.NPCS.pell.x, World.NPCS.pell.z, 9)) return;
    p.ch.gold -= c.cost;
    p.ch.wardrobe.push(id);
    toast(p, `Bought: ${c.name}.`);
    changed(p);
  }
  function broadcastLook(p) { pending.push([OP.LOOK, p.id, p.ch.look]); }
  function onEquip(p, data) {
    const id = data && data.id, c = World.COSMETICS[id];
    if (!c || !p.ch.wardrobe.includes(id)) return;
    p.ch.look[c.slot] = id;
    broadcastLook(p);
    changed(p);
  }
  function onDye(p, data) {
    const part = data && data.part, color = data && data.color;
    if (!['robeColor', 'trimColor', 'hatColor'].includes(part) || !World.DYES.includes(color)) return;
    if (p.ch.look[part] === color) return;
    if (p.ch.gold < World.DYE_COST) return toast(p, `Dyes cost ${World.DYE_COST} gold.`);
    p.ch.gold -= World.DYE_COST;
    p.ch.look[part] = color;
    broadcastLook(p);
    changed(p);
  }
  function findSummon(ch, uid) {
    const i = ch.team.findIndex((s) => s.uid === uid);
    if (i >= 0) return { list: ch.team, i, s: ch.team[i] };
    const j = ch.archive.findIndex((s) => s.uid === uid);
    if (j >= 0) return { list: ch.archive, i: j, s: ch.archive[j] };
    return null;
  }
  function onUpgrade(p, data) {
    const f = findSummon(p.ch, Number(data && data.uid));
    const u = World.UPGRADES.find((x) => x.key === (data && data.key));
    if (!f || !u || p.duelId) return;
    f.s.up = f.s.up || {};
    if ((f.s.up[u.key] || 0) >= u.max || p.ch.ap < u.cost) return;
    p.ch.ap -= u.cost;
    f.s.up[u.key] = (f.s.up[u.key] || 0) + 1;
    toast(p, `${World.SPECIES[f.s.sp].name}: ${u.name} sphere unlocked (${u.desc}).`);
    changed(p);
  }
  function onSwap(p, data) {
    if (p.duelId) return;
    const ch = p.ch, uid = Number(data && data.uid);
    const i = ch.archive.findIndex((s) => s.uid === uid);
    if (i < 0) return;
    const s = ch.archive.splice(i, 1)[0];
    if (ch.team.length >= World.slots(ch)) ch.archive.push(ch.team.pop());
    ch.team.push(s);
    changed(p);
  }
  function onStore(p, data) {
    if (p.duelId) return;
    const ch = p.ch, uid = Number(data && data.uid);
    const i = ch.team.findIndex((s) => s.uid === uid);
    if (i < 0 || ch.team.length <= 1) return;
    ch.archive.push(ch.team.splice(i, 1)[0]);
    changed(p);
  }
  function onRelease(p, data) {
    if (p.duelId) return;
    const ch = p.ch, uid = Number(data && data.uid);
    const i = ch.archive.findIndex((s) => s.uid === uid);
    if (i < 0) return;
    const s = ch.archive.splice(i, 1)[0];
    toast(p, `${World.SPECIES[s.sp].name} was released back into the vale.`);
    changed(p);
  }
  function onBindChoice(p, data) {
    const offer = p.bindOffer;
    p.bindOffer = null;
    if (!offer || !(data && data.hardcore)) return;
    const f = findSummon(p.ch, offer.uid);
    if (!f) return;
    f.s.hc = true;
    toast(p, `${World.SPECIES[f.s.sp].name} is bound by a Hardcore pact: 30% stronger, but gone forever if it falls.`);
    changed(p);
  }

  // --------------------------------------------------------------- houses
  function houseOf(p) { const owner = p.zone.startsWith('house:') ? p.zone.slice(6) : p.username; const oc = byUser.get(owner); return oc ? players.get(oc).ch.house : p.ch.house; }
  function houseState(ownerUser) {
    const oc = byUser.get(ownerUser);
    if (!oc) return null;
    const o = players.get(oc);
    return { owner: ownerUser, ownerName: o.ch.name, type: o.ch.house.type, items: o.ch.house.items };
  }
  function sendHouseToZone(ownerUser) {
    const st = houseState(ownerUser);
    if (!st) return;
    for (const q of players.values()) if (q.zone === 'house:' + ownerUser) transport.send(q.connId, 'house_state', st);
  }
  function enterHouse(p, ownerUser) {
    if (p.duelId) return;
    const oc = byUser.get(ownerUser);
    if (!oc) return toast(p, 'That wizard is not online.');
    if (p.zone === 'world') p.worldPos = { x: p.x, z: p.z };
    const h = World.HOUSES[players.get(oc).ch.house.type];
    teleport(p, 0, h.d / 2 - 1.5, 'house:' + ownerUser);
    transport.send(p.connId, 'house_state', houseState(ownerUser));
    if (ownerUser !== p.username) {
      const owner = players.get(oc);
      toast(owner, `${p.ch.name} is visiting your house.`);
    }
  }
  function leaveHouse(p) {
    if (p.zone === 'world') return;
    const wp = p.worldPos || World.OBJECTS.housedoor;
    teleport(p, wp.x, wp.z + 1.5, 'world');
    p.worldPos = null;
    transport.send(p.connId, 'house_state', null);
  }
  function onVisit(p, data) {
    const name = cleanText(data && data.name, 16).toLowerCase();
    for (const q of players.values()) if (q.ch.name.toLowerCase() === name) return enterHouse(p, q.username);
    toast(p, 'No wizard by that name is online.');
  }
  function inOwnHouse(p) { return p.zone === 'house:' + p.username; }
  function onPlace(p, data) {
    if (!inOwnHouse(p) || !data) return;
    const ch = p.ch, f = World.FURNITURE[data.f], h = World.HOUSES[ch.house.type];
    if (!f || !(ch.furniture[data.f] > 0) || ch.house.items.length >= World.MAX_FURNITURE) return;
    const x = World.clamp(Number(data.x) || 0, -h.w / 2 + 0.3, h.w / 2 - 0.3), z = World.clamp(Number(data.z) || 0, -h.d / 2 + 0.3, h.d / 2 - 0.3);
    ch.furniture[data.f]--;
    ch.house.items.push({ f: data.f, x: round2(x), z: round2(z), r: Math.round(Number(data.r) || 0) % 8 });
    sendHouseToZone(p.username);
    changed(p);
  }
  function onMoveItem(p, data) {
    if (!inOwnHouse(p) || !data) return;
    const ch = p.ch, it = ch.house.items[data.i], h = World.HOUSES[ch.house.type];
    if (!it) return;
    it.x = round2(World.clamp(Number(data.x) || 0, -h.w / 2 + 0.3, h.w / 2 - 0.3));
    it.z = round2(World.clamp(Number(data.z) || 0, -h.d / 2 + 0.3, h.d / 2 - 0.3));
    it.r = (Math.round(Number(data.r) || 0) % 8 + 8) % 8;
    sendHouseToZone(p.username);
    changed(p);
  }
  function onRemoveItem(p, data) {
    if (!inOwnHouse(p) || !data) return;
    const ch = p.ch, it = ch.house.items[data.i];
    if (!it) return;
    ch.house.items.splice(data.i, 1);
    giveFurniture(p, it.f);
    sendHouseToZone(p.username);
    changed(p);
  }
  function onBuyFurniture(p, data) {
    const f = World.FURNITURE[data && data.f];
    if (!f || !f.cost || p.ch.gold < f.cost) return;
    if (!near(p, World.NPCS.brann.x, World.NPCS.brann.z, 9) && !inOwnHouse(p)) return;
    p.ch.gold -= f.cost;
    giveFurniture(p, data.f);
    toast(p, `Bought: ${f.name}. Place it from the House page of your Book.`);
    changed(p);
  }
  function onBuyHouse(p, data) {
    const id = data && data.type, h = World.HOUSES[id];
    if (!h || p.duelId) return;
    const ch = p.ch;
    if (!ch.house.owned.includes(id)) {
      if (ch.gold < h.cost || !near(p, World.NPCS.brann.x, World.NPCS.brann.z, 9)) return;
      ch.gold -= h.cost;
      ch.house.owned.push(id);
      toast(p, `You bought ${h.name}!`);
    }
    // Moving house: furniture goes back into storage
    if (ch.house.type !== id) {
      for (const it of ch.house.items) giveFurniture(p, it.f);
      ch.house.items = [];
      ch.house.type = id;
      for (const q of players.values()) if (q.zone === 'house:' + p.username) leaveHouse(q);
      toast(p, `${h.name} is now your home. Your furniture is in storage.`);
    }
    changed(p);
  }

  // --------------------------------------------------------------- monsters
  function spawnMobs() {
    for (const [sp, x, z, lvl] of World.SPAWNS) {
      const id = nextMobId++;
      mobs.set(id, { id, sp, lvl: lvl || 1, home: { x, z }, x, z, dir: Math.random() * 6.28, alive: true, respawnAt: 0, duelId: null, timer: rnd(0, 3), wander: false, cool: 0 });
    }
  }
  function mobWalkable(m, x, z) {
    if (m.sp === 'valewyrm') return Math.hypot(x - World.LAKE.x, z - World.LAKE.z) < World.LAKE.r * 1.05;
    return World.walkable(x, z) && World.heightAt(x, z) > World.WATER_Y + 0.2;
  }
  function eligible(p, m) {
    return p.zone === 'world' && p.ch.hasBook && !p.duelId && now() > p.cool && p.ch.hp > 0 &&
      !(m.sp === 'inkshade' && p.ch.faction === 'inkbound');
  }
  function mobTick(dt) {
    const t = now();
    const awake = [];
    for (const p of players.values()) if (p.zone === 'world') awake.push(p);
    for (const m of mobs.values()) {
      if (!m.alive) {
        if (m.respawnAt && t > m.respawnAt) {
          m.alive = true; m.respawnAt = 0; m.x = m.home.x; m.z = m.home.z;
          pending.push([OP.MOB_SPAWN, m.id, m.sp, m.x, m.z, round2(m.dir), m.lvl]);
        }
        continue;
      }
      if (m.duelId) continue;
      // Monsters far from every player doze, so a big world costs nothing when it's empty.
      if (!awake.some((p) => Math.abs(p.x - m.x) < 180 && Math.abs(p.z - m.z) < 180)) continue;
      let target = null, best = m.sp === 'valewyrm' ? 9 : 10;
      if (t > m.cool) {
        for (const p of players.values()) {
          if (!eligible(p, m)) continue;
          const d = Math.hypot(p.x - m.x, p.z - m.z);
          if (d < best) { best = d; target = p; }
        }
      }
      let speed = 0;
      if (target) {
        if (best < 2.4) { startDuel(m, target); continue; }
        m.dir = Math.atan2(target.x - m.x, target.z - m.z);
        speed = m.sp === 'thornback' ? 2.8 : m.sp === 'valewyrm' ? 3.4 : 4.6;
      } else {
        m.timer -= dt;
        if (m.timer <= 0) { m.timer = rnd(2, 5); m.wander = Math.random() < 0.6; m.dir += rnd(-1.5, 1.5); }
        if (Math.hypot(m.x - m.home.x, m.z - m.home.z) > 14) m.dir = Math.atan2(m.home.x - m.x, m.home.z - m.z);
        if (m.wander) speed = m.sp === 'valewyrm' ? 1.4 : 1.8;
      }
      if (speed) {
        const nx = m.x + Math.sin(m.dir) * speed * dt, nz = m.z + Math.cos(m.dir) * speed * dt;
        if (mobWalkable(m, nx, nz)) { m.x = nx; m.z = nz; } else m.dir += Math.PI * 0.7;
        dirtyMobs.add(m);
      }
    }
  }

  // --------------------------------------------------------------- duels
  /*
   * Positions: the monster stays where it was. Players line up 6 m away facing it,
   * their summons stand between. d.dx/dz points from the monster toward the players.
   */
  function slotPos(d, i) {
    const offs = [0, 2.4, -2.4, 4.8][i] || 0;
    return { x: round2(d.mx + d.dx * 6 - d.dz * offs), z: round2(d.mz + d.dz * 6 + d.dx * offs) };
  }
  function summonPos(d, i, k) {
    const offs = ([0, 2.4, -2.4, 4.8][i] || 0) + (k - 1) * 0.9;
    return { x: round2(d.mx + d.dx * 3.6 - d.dz * offs), z: round2(d.mz + d.dz * 3.6 + d.dx * offs) };
  }
  function startDuel(m, p) {
    if (m.duelId || p.duelId || !m.alive) return null;
    const sp = World.SPECIES[m.sp];
    let dx = p.x - m.x, dz = p.z - m.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    const d = {
      id: nextDuelId++, mobId: m.id, sp: m.sp, mx: m.x, mz: m.z, dx, dz, cx: m.x + dx * 3, cz: m.z + dz * 3,
      order: [], states: new Map(), round: 1, phase: 'plan', deadline: now() + PLAN_MS, over: false,
      mob: { hp: Math.round(sp.hp * World.mobScale(m.lvl).hp), maxHp: Math.round(sp.hp * World.mobScale(m.lvl).hp), pips: 1, ward: 0, hex: 0, burns: [] },
      lvl: m.lvl || 1,
    };
    duels.set(d.id, d);
    m.duelId = d.id;
    m.dir = Math.atan2(dx, dz);
    pending.push([OP.DUEL_OPEN, d.id, round2(d.cx), round2(d.cz), round2(dx), round2(dz), m.id]);
    addToDuel(d, p);
    sendDuel(d);
    return d;
  }
  function drawCards(st, ch) {
    let guard = 0;
    while (st.hand.length < HAND_SIZE && guard++ < 40) {
      if (!st.deck.length) { if (!st.discard.length) break; st.deck = shuffle(st.discard); st.discard = []; }
      const key = st.deck.pop();
      if (key.startsWith('summon:') && st.used.has(Number(key.slice(7)))) { st.discard.push(key); continue; }
      if (!World.cardInfo(key, ch)) continue;
      st.hand.push(key);
    }
  }
  function addToDuel(d, p) {
    const i = d.order.length;
    const st = { deck: shuffle(World.deckFor(p.ch)), hand: [], discard: [], pips: 1, ready: false, choice: null, focus: false, ward: 0, hex: 0, down: p.ch.hp <= 0, summons: [], used: new Set(), slot: i };
    drawCards(st, p.ch);
    d.order.push(p.connId);
    d.states.set(p.connId, st);
    p.duelId = d.id;
    const pos = slotPos(d, i);
    teleport(p, pos.x, pos.z);
    p.dir = Math.round(Math.atan2(-d.dx, -d.dz) * 180 / Math.PI + 360) % 360;
    p.ch.seen[d.sp] = true;
  }
  function onEngage(p, data) {
    const m = mobs.get(data && data.mobId);
    if (!m || !m.alive || m.duelId || !eligible(p, m)) return;
    if (Math.hypot(p.x - m.x, p.z - m.z) > 5) return;
    startDuel(m, p);
  }
  function onJoinDuel(p, data) {
    const d = duels.get(data && data.duelId);
    if (!d || d.over || p.duelId || d.order.length >= MAX_DUEL_PLAYERS) return;
    if (!p.ch.hasBook || p.zone !== 'world' || Math.hypot(p.x - d.cx, p.z - d.cz) > 14) return;
    if (d.sp === 'inkshade' && p.ch.faction === 'inkbound') return toast(p, 'You cannot raise your Book against the Inkbound.');
    if (p.ch.hp <= 0) return;
    addToDuel(d, p);
    for (const c of d.order) if (c !== p.connId) toast(players.get(c), `${p.ch.name} joined the duel!`);
    sendDuel(d);
  }
  function duelView(d, forConn) {
    const ps = d.order.map((c) => {
      const p = players.get(c), st = d.states.get(c);
      return {
        id: p.id, name: p.ch.name, school: p.ch.school, level: p.ch.level, hp: p.ch.hp, maxHp: World.maxHp(p.ch.level), pips: st.pips,
        ready: st.ready, down: st.down, ward: st.ward, hex: st.hex, focus: st.focus, slot: slotPos(d, st.slot),
        summons: st.summons.map((s, k) => ({ sid: s.sid, sp: s.sp, hp: s.hp, maxHp: s.maxHp, down: s.down, hc: s.hc, ward: s.ward, pos: summonPos(d, st.slot, k) })),
      };
    });
    const sp = World.SPECIES[d.sp];
    const view = {
      id: d.id, round: d.round, phase: d.phase, deadline: d.deadline, serverTime: now(),
      center: { x: d.cx, z: d.cz }, dir: { x: d.dx, z: d.dz }, players: ps,
      mob: { id: d.mobId, sp: d.sp, name: sp.name, rank: sp.rank, hp: d.mob.hp, maxHp: d.mob.maxHp, pips: d.mob.pips, ward: d.mob.ward, hex: d.mob.hex, burning: d.mob.burns.length > 0, pos: { x: d.mx, z: d.mz }, bindable: !sp.unbindable },
    };
    const st = d.states.get(forConn);
    if (st) {
      const ch = players.get(forConn).ch;
      view.you = { hand: st.hand.map((k) => Object.assign({ key: k }, World.cardInfo(k, ch))), choice: st.choice, ready: st.ready, pips: st.pips, down: st.down, bindSpace: hasBindSpace(ch) };
    }
    return view;
  }
  function sendDuel(d) { for (const c of d.order) transport.send(c, 'duel_state', duelView(d, c)); }
  function hasBindSpace(ch) { return ch.team.length < World.slots(ch) || ch.archive.length < 12; }

  function onPlay(p, data) {
    const d = duels.get(p.duelId);
    if (!d || d.phase !== 'plan') return;
    const st = d.states.get(p.connId);
    if (!st || st.down) return;
    if (data && data.pass) { st.choice = null; st.ready = true; }
    else {
      const i = Number(data && data.i);
      const key = st.hand[i];
      if (!key) return;
      const card = World.cardInfo(key, p.ch);
      if (!card || card.pips > st.pips) return toast(p, 'Not enough pips for that card.');
      if (card.kind === 'bind') {
        const sp = World.SPECIES[d.sp];
        if (sp.unbindable) return toast(p, 'Inkbound cannot be bound.');
        if (d.mob.hp / d.mob.maxHp > 0.4) return toast(p, 'Weaken it below 40% first.');
        if (!hasBindSpace(p.ch)) return toast(p, 'Your Book is full. Release a summon first.');
      }
      st.choice = key; st.ready = true;
    }
    sendDuel(d);
    if (d.order.every((c) => { const s = d.states.get(c); return s.ready || s.down; })) resolveRound(d);
  }
  function onUndo(p) {
    const d = duels.get(p.duelId);
    if (!d || d.phase !== 'plan') return;
    const st = d.states.get(p.connId);
    if (!st) return;
    st.choice = null; st.ready = false;
    sendDuel(d);
  }
  function onFlee(p) { if (p.duelId) leaveDuel(p, 'fled'); }

  function leaveDuel(p, why) {
    const d = duels.get(p.duelId);
    p.duelId = null;
    p.cool = now() + 8000;
    if (!d) return;
    const st = d.states.get(p.connId);
    d.order = d.order.filter((c) => c !== p.connId);
    d.states.delete(p.connId);
    if (st) loseHardcoreSummons(p, st);
    transport.send(p.connId, 'duel_end', { id: d.id, result: why });
    markSave(p);
    if (!d.order.length) endDuel(d, 'abandon');
    else { sendDuel(d); if (d.phase === 'plan' && d.order.every((c) => { const s = d.states.get(c); return s.ready || s.down; })) resolveRound(d); }
  }
  function loseHardcoreSummons(p, st) {
    for (const s of st.summons) {
      if (s.down && s.hc) {
        const i = p.ch.team.findIndex((x) => x.uid === s.uid);
        if (i >= 0) { p.ch.team.splice(i, 1); toast(p, `${World.SPECIES[s.sp].name} has fallen. A Hardcore pact cannot be undone.`); }
      }
    }
  }

  function allyTargets(d) {
    const out = [];
    for (const c of d.order) {
      const p = players.get(c), st = d.states.get(c);
      if (!st.down) out.push({ kind: 'p', p, st });
      for (const s of st.summons) if (!s.down) out.push({ kind: 's', s, p, st });
    }
    return out;
  }
  function hitMob(d, amount, ev) {
    let dmg = amount;
    if (d.mob.ward) { dmg = Math.round(dmg * (1 - d.mob.ward)); d.mob.ward = 0; ev.blocked = true; }
    dmg = Math.max(1, dmg);
    d.mob.hp = Math.max(0, d.mob.hp - dmg);
    return dmg;
  }
  function hitAlly(t, amount) {
    let dmg = amount;
    const holder = t.kind === 'p' ? t.st : t.s;
    if (holder.ward) { dmg = Math.round(dmg * (1 - holder.ward)); holder.ward = 0; }
    dmg = Math.max(1, dmg);
    if (t.kind === 'p') {
      t.p.ch.hp = Math.max(0, t.p.ch.hp - dmg);
      if (t.p.ch.hp <= 0) t.st.down = true;
    } else {
      t.s.hp = Math.max(0, t.s.hp - dmg);
      if (t.s.hp <= 0) t.s.down = true;
    }
    return dmg;
  }
  const allyRef = (t) => (t.kind === 'p' ? { p: t.p.id } : { s: t.s.sid });

  function resolveRound(d) {
    if (d.phase !== 'plan' || d.over) return;
    d.phase = 'resolve';
    const events = [];
    const mobAlive = () => d.mob.hp > 0;

    // Players act in the order they joined, each followed by their summons
    for (const c of [...d.order]) {
      const p = players.get(c), st = d.states.get(c);
      if (!p || !st) continue;
      if (!st.down && st.choice) {
        const key = st.choice, card = World.cardInfo(key, p.ch);
        const hi = st.hand.indexOf(key);
        if (hi >= 0) st.hand.splice(hi, 1);
        st.discard.push(key);
        const acc = card && World.SCHOOLS[card.school] ? World.SCHOOLS[card.school].accuracy : 1;
        if (!card) { /* card vanished (summon released) */ }
        else if (Math.random() > acc) events.push({ t: 'fizzle', by: { p: p.id }, card: card.name, school: card.school });
        else {
          st.pips -= card.pips;
          const ev = { t: 'cast', by: { p: p.id }, card: card.name, kind: card.kind, school: card.school, hits: [], heals: [], wards: [] };
          const boost = World.levelDamage(p.ch.level) * (st.focus && ['attack', 'hex'].includes(card.kind) ? 1.35 : 1) * (st.hex ? 0.7 : 1);
          if (card.kind === 'attack' || card.kind === 'hex') {
            st.focus = false;
            const dmg = hitMob(d, Math.round(rndInt(card.dmg[0], card.dmg[1]) * boost), ev);
            ev.hits.push({ m: true, dmg });
            if (card.drain) { const h = Math.round(dmg * card.drain); p.ch.hp = Math.min(World.maxHp(p.ch.level), p.ch.hp + h); ev.heals.push({ p: p.id, amt: h }); }
            if (card.burn) d.mob.burns.push({ dmg: card.burn[0], left: card.burn[1] });
            if (card.kind === 'hex') d.mob.hex = 2;
          } else if (card.kind === 'heal') {
            const targets = card.all ? allyTargets(d) : [{ kind: 'p', p, st }];
            for (const t of targets) {
              if (t.kind === 'p') { t.p.ch.hp = Math.min(World.maxHp(t.p.ch.level), t.p.ch.hp + card.heal); ev.heals.push({ p: t.p.id, amt: card.heal }); }
              else { t.s.hp = Math.min(t.s.maxHp, t.s.hp + card.heal); ev.heals.push({ s: t.s.sid, amt: card.heal }); }
            }
          } else if (card.kind === 'ward') {
            const targets = card.all ? allyTargets(d) : [{ kind: 'p', p, st }];
            for (const t of targets) { (t.kind === 'p' ? t.st : t.s).ward = card.ward; ev.wards.push(allyRef(t)); }
          } else if (card.kind === 'focus') {
            st.focus = true;
          } else if (card.kind === 'summon') {
            const sStats = World.summonStats({ sp: card.sp, up: (p.ch.team.find((x) => x.uid === card.uid) || {}).up, hc: card.hc });
            const s = { sid: `${p.id}:${card.uid}`, uid: card.uid, sp: card.sp, hp: sStats.hp, maxHp: sStats.hp, dmg: sStats.dmg, hc: card.hc, ward: 0, down: false };
            st.summons.push(s);
            st.used.add(card.uid);
            ev.summon = { sid: s.sid, sp: s.sp, hp: s.hp, maxHp: s.maxHp, hc: s.hc, pos: summonPos(d, st.slot, st.summons.length - 1) };
          } else if (card.kind === 'bind') {
            const sp = World.SPECIES[d.sp];
            const ratio = d.mob.hp / d.mob.maxHp;
            const chance = sp.unbindable || ratio > 0.4 ? 0 : World.clamp(World.BIND_BASE[sp.rank] * (1.3 - ratio), 0.08, 0.95);
            ev.bind = Math.random() < chance;
            if (ev.bind) d.boundBy = c;
          }
          events.push(ev);
          if (d.boundBy) break;
        }
      }
      if (!mobAlive() || d.boundBy) break;
      // This player's summons attack
      for (const s of st.summons) {
        if (s.down || !mobAlive()) continue;
        const ev = { t: 'minion', by: { s: s.sid }, sp: s.sp, hits: [] };
        ev.hits.push({ m: true, dmg: hitMob(d, rndInt(s.dmg[0], s.dmg[1]), ev) });
        events.push(ev);
      }
      if (!mobAlive()) break;
    }

    // The monster answers
    if (mobAlive() && !d.boundBy) {
      const sp = World.SPECIES[d.sp];
      const targets = allyTargets(d);
      if (targets.length) {
        const affordable = sp.moves.filter((mv) => mv.pips <= d.mob.pips);
        let mv = null;
        const healMove = affordable.find((x) => x.heal);
        if (healMove && d.mob.hp / d.mob.maxHp < 0.35 && Math.random() < 0.7) mv = healMove;
        if (!mv) {
          const attacks = affordable.filter((x) => !x.heal).sort((a, b) => b.pips - a.pips);
          mv = Math.random() < 0.7 ? attacks[0] : pick(attacks);
        }
        const ev = { t: 'mob', name: mv.name, hits: [], heals: [], fizzle: false };
        if (Math.random() > 0.85) { ev.fizzle = true; }
        else {
          d.mob.pips -= mv.pips;
          const power = d.mob.hex ? 0.7 : 1;
          if (mv.heal) { d.mob.hp = Math.min(d.mob.maxHp, d.mob.hp + mv.heal); ev.heals.push({ m: true, amt: mv.heal }); }
          else if (mv.ward) { d.mob.ward = mv.ward; ev.ward = true; }
          else {
            const hitList = mv.all ? targets : [pick(targets)];
            for (const t of hitList) {
              const dmg = hitAlly(t, Math.round(rndInt(mv.dmg[0], mv.dmg[1]) * power * World.mobScale(d.lvl).dmg));
              ev.hits.push(Object.assign(allyRef(t), { dmg, down: t.kind === 'p' ? t.st.down : t.s.down }));
              if (mv.hex && t.kind === 'p') t.st.hex = 2;
              if (mv.drain) { const h = Math.round(dmg * mv.drain); d.mob.hp = Math.min(d.mob.maxHp, d.mob.hp + h); ev.heals.push({ m: true, amt: h }); }
            }
          }
        }
        events.push(ev);
      }
      // Burns tick at the end of the round
      if (d.mob.burns.length && mobAlive()) {
        let total = 0;
        for (const b of d.mob.burns) { total += b.dmg; b.left--; }
        d.mob.burns = d.mob.burns.filter((b) => b.left > 0);
        d.mob.hp = Math.max(0, d.mob.hp - total);
        events.push({ t: 'burn', dmg: total });
      }
    }

    const outcome = d.boundBy ? 'bound' : !mobAlive() ? 'win' : d.order.every((c) => d.states.get(c).down) ? 'lose' : null;
    for (const c of d.order) transport.send(c, 'duel_events', { id: d.id, round: d.round, events });
    if (outcome) {
      d.over = true;
      setTimeoutFn(() => endDuel(d, outcome), events.length * EVENT_MS + 400);
      return;
    }
    // Next round
    d.round++;
    if (d.mob.hex) d.mob.hex--;
    d.mob.pips = Math.min(MAX_PIPS, d.mob.pips + 1);
    for (const c of d.order) {
      const st = d.states.get(c), p = players.get(c);
      st.pips = Math.min(MAX_PIPS, st.pips + 1);
      st.ready = false; st.choice = null;
      if (st.hex) st.hex--;
      drawCards(st, p.ch);
    }
    d.phase = 'plan';
    d.deadline = now() + PLAN_MS + events.length * EVENT_MS;
    sendDuel(d);
    for (const c of d.order) markSave(players.get(c));
  }
  const setTimeoutFn = opts.setTimeout || setTimeout;

  function endDuel(d, outcome) {
    if (!duels.has(d.id)) return;
    duels.delete(d.id);
    d.over = true;
    const m = mobs.get(d.mobId);
    const sp = World.SPECIES[d.sp];
    pending.push([OP.DUEL_CLOSE, d.id]);
    for (const c of d.order) {
      const p = players.get(c);
      if (!p) continue;
      const st = d.states.get(c);
      p.duelId = null;
      loseHardcoreSummons(p, st);
      const res = { id: d.id, result: outcome, sp: d.sp };
      if (outcome === 'win' || outcome === 'bound') {
        const r0 = World.REWARD[sp.rank] || World.REWARD.C, k = World.mobScale(d.lvl).reward;
        const r = { xp: Math.round(r0.xp * k), gold: Math.round(r0.gold * k) };
        p.ch.gold += r.gold;
        p.ch.wins++;
        const ap = sp.boss ? 2 : Math.random() < 0.25 ? 1 : 0;
        p.ch.ap += ap;
        res.rewards = { xp: r.xp, gold: r.gold, ap };
        if (st.down) p.ch.hp = Math.round(World.maxHp(p.ch.level) * 0.2);
        for (const [cid, chance] of World.DROPS[d.sp] || []) if (Math.random() < chance && giveCosmetic(p, cid)) res.drop = cid;
        if (d.sp === 'valewyrm' && !p.ch.furniture.trophy && !p.ch.done.wyrm) res.trophyHint = true;
        addXp(p, r.xp);
        questEvent(p, 'win:' + d.sp);
        if (outcome === 'bound' && c === d.boundBy) {
          const s = { uid: p.ch.uid++, sp: d.sp, up: { vigor: 0, fang: 0 }, hc: false };
          const toTeam = p.ch.team.length < World.slots(p.ch);
          (toTeam ? p.ch.team : p.ch.archive).push(s);
          p.ch.binds++;
          p.ch.seen[d.sp] = true;
          res.bound = { uid: s.uid, sp: d.sp, toTeam };
          p.bindOffer = { uid: s.uid };
          questEvent(p, 'bind');
        }
        p.cool = now() + 3000;
      } else if (outcome === 'lose') {
        p.ch.hp = Math.round(World.maxHp(p.ch.level) * 0.5);
        p.cool = now() + 10000;
        teleport(p, TOWN_SPAWN.x + rnd(-2, 2), TOWN_SPAWN.z);
      }
      transport.send(c, 'duel_end', res);
      changed(p);
    }
    if (!m) return;
    m.duelId = null;
    if (outcome === 'win' || outcome === 'bound') {
      m.alive = false;
      m.respawnAt = now() + (sp.boss ? 120000 : 60000);
      pending.push([OP.MOB_GONE, m.id]);
    } else {
      m.cool = now() + 6000;
    }
  }
  function duelTick() {
    const t = now();
    for (const d of duels.values()) if (!d.over && d.phase === 'plan' && t > d.deadline) {
      for (const c of d.order) { const st = d.states.get(c); if (!st.ready) { st.ready = true; st.choice = null; } }
      resolveRound(d);
    }
  }

  // --------------------------------------------------------------- loops
  function flush() {
    if (!pending.length && !dirtyPlayers.size && !dirtyMobs.size) return;
    const started = process.hrtime.bigint();
    const entries = pending;
    pending = [];
    for (const p of dirtyPlayers) entries.push([OP.UPDATE, p.id, p.x, p.z, p.dir, p.anim]);
    dirtyPlayers.clear();
    for (const m of dirtyMobs) if (m.alive) entries.push([OP.MOB, m.id, round2(m.x), round2(m.z), round2(m.dir), m.duelId ? 0 : 1]);
    dirtyMobs.clear();
    const payload = { t: now(), e: entries };
    transport.broadcast('server_update_batch', payload);
    stats.lastFlushMs = Number(process.hrtime.bigint() - started) / 1e6;
    const bytes = Buffer.byteLength(JSON.stringify(payload)) + 30;
    counters.outBytes += bytes * transport.count();
    counters.batches++;
    counters.entries += entries.length;
    stats.batchesSent++;
    stats.lastBatchEntries = entries.length;
    stats.lastBatchBytes = bytes;
  }
  function regenTick() {
    for (const p of players.values()) {
      if (p.duelId) continue;
      const mx = World.maxHp(p.ch.level);
      if (p.ch.hp < mx) { p.ch.hp = Math.min(mx, p.ch.hp + Math.ceil(mx * 0.03)); sendChar(p); markSave(p); }
    }
  }
  async function saveTick() { const t = now(); for (const p of players.values()) if (p.saveDue && t > p.saveDue) await saveNow(p); }
  async function saveAll() { for (const p of players.values()) await saveNow(p); }

  function handle(connId, event, data) {
    const p = players.get(connId);
    if (!p) return;
    switch (event) {
      case 'player_update': return onMove(p, data);
      case 'chat': return onChat(p, data);
      case 'talk': return onTalk(p, data);
      case 'dialog_choice': return onDialogChoice(p, data);
      case 'interact': return onInteract(p, data);
      case 'travel': return onTravel(p, data);
      case 'pickup': return onPickup(p, data);
      case 'engage': return onEngage(p, data);
      case 'join_duel': return onJoinDuel(p, data);
      case 'duel_play': return onPlay(p, data);
      case 'duel_undo': return onUndo(p);
      case 'duel_flee': return onFlee(p);
      case 'bind_choice': return onBindChoice(p, data);
      case 'shop_buy': return onShopBuy(p, data);
      case 'buy_cosmetic': return onBuyCosmetic(p, data);
      case 'equip': return onEquip(p, data);
      case 'dye': return onDye(p, data);
      case 'upgrade': return onUpgrade(p, data);
      case 'swap': return onSwap(p, data);
      case 'store': return onStore(p, data);
      case 'release': return onRelease(p, data);
      case 'house_enter': return enterHouse(p, p.username);
      case 'house_leave': return leaveHouse(p);
      case 'house_visit': return onVisit(p, data);
      case 'house_place': return onPlace(p, data);
      case 'house_move': return onMoveItem(p, data);
      case 'house_remove': return onRemoveItem(p, data);
      case 'buy_furniture': return onBuyFurniture(p, data);
      case 'buy_house': return onBuyHouse(p, data);
      default: return undefined;
    }
  }

  const timers = [];
  function startLoops() {
    let lastMob = now();
    timers.push(setInterval(() => { try { flush(); } catch (e) { console.error('flush', e); } }, config.tickMs));
    timers.push(setInterval(() => { const t = now(); try { mobTick((t - lastMob) / 1000); } catch (e) { console.error('mobs', e); } lastMob = t; }, 200));
    timers.push(setInterval(() => { try { duelTick(); } catch (e) { console.error('duels', e); } }, 250));
    timers.push(setInterval(regenTick, 2000));
    timers.push(setInterval(() => { saveTick().catch((e) => console.error('save', e)); }, 1000));
  }
  function stopLoops() { for (const t of timers) clearInterval(t); timers.length = 0; }

  spawnMobs();

  return {
    register, login, forgot, resetPassword, logout, me, verify, createCharacter,
    connect, spectate, unspectate, disconnect, handle,
    flush, mobTick, duelTick, regenTick, saveAll, startLoops, stopLoops,
    stats, counters, live, config,
    get playerCount() { return players.size; },
    get spectatorCount() { return spectators; },
    _debug: { players, mobs, duels, byUser, startDuel, resolveRound, endDuel, questEvent },
  };
}

// ======================================================================= wiring (Express + Socket.IO)
/**
 * Sends email through an HTTP email service (Render's free plan blocks normal mail ports).
 * Set BREVO_API_KEY (free, brevo.com) or RESEND_API_KEY, plus MAIL_FROM (the sender address you verified there).
 * Emails show as from "Keystone Realms" (change with MAIL_FROM_NAME).
 */
function makeMailer() {
  const from = process.env.MAIL_FROM, name = process.env.MAIL_FROM_NAME || 'Keystone Realms';
  if (!from) return null;
  if (process.env.BREVO_API_KEY) {
    return async (m) => {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { name, email: from }, to: [{ email: m.to }], subject: m.subject, htmlContent: m.html, textContent: m.text }),
      });
      if (!r.ok) throw new Error('Brevo ' + r.status + ' ' + (await r.text()).slice(0, 200));
    };
  }
  if (process.env.RESEND_API_KEY) {
    return async (m) => {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: `${name} <${from}>`, to: [m.to], subject: m.subject, html: m.html, text: m.text }),
      });
      if (!r.ok) throw new Error('Resend ' + r.status + ' ' + (await r.text()).slice(0, 200));
    };
  }
  return null;
}

async function start() {
  const http = require('node:http');
  const { monitorEventLoopDelay } = require('node:perf_hooks');
  const express = require('express');
  const { Server } = require('socket.io');

  const PORT = Number(process.env.PORT) || 3000;
  const store = process.env.DATABASE_URL ? new PgStore(process.env.DATABASE_URL) : new FileStore(process.env.DATA_FILE || path.join(__dirname, 'data.json'));
  await store.init();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));
  // Let the game page work from other sites too (e.g. Keystone Arcade)
  app.use('/api', (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, { perMessageDeflate: false, httpCompression: false, transports: ['websocket'], maxHttpBufferSize: 20000, cors: { origin: process.env.CORS_ORIGIN || '*' } });
  // Online co-op relay for Keystone Arcade web games (Godbreaker). Separate /coop namespace, no login needed.
  require('./coop.js')(io);

  const transport = {
    send: (connId, ev, data) => io.to(connId).emit(ev, data),
    broadcast: (ev, data) => io.emit(ev, data),
    kick: (connId) => { const s = io.sockets.sockets.get(connId); if (s) { s.emit('kicked', { reason: 'You logged in somewhere else.' }); s.disconnect(true); } },
    count: () => io.engine.clientsCount,
  };
  const mailer = makeMailer();
  const core = createCore({ store, transport, mailer, config: { maxPlayers: Number(process.env.MAX_PLAYERS) || 60, publicUrl: process.env.PUBLIC_URL } });

  // Simple brute-force protection for login/register
  const attempts = new Map();
  function limited(req) {
    const key = req.ip || 'x', t = Date.now();
    const list = (attempts.get(key) || []).filter((x) => t - x < 600000);
    list.push(t);
    attempts.set(key, list);
    return list.length > 30;
  }
  const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Server error. Try again.' }); });

  app.post('/api/register', wrap(async (req, res) => { if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' }); res.json(await core.register(req.body)); }));
  app.post('/api/login', wrap(async (req, res) => { if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' }); res.json(await core.login(req.body)); }));
  app.post('/api/forgot', wrap(async (req, res) => { if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' }); res.json(await core.forgot(req.body)); }));
  app.post('/api/reset', wrap(async (req, res) => { if (limited(req)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' }); res.json(await core.resetPassword(req.body)); }));
  app.post('/api/logout', wrap(async (req, res) => res.json(await core.logout(bearer(req)))));
  app.get('/api/me', wrap(async (req, res) => res.json(await core.me(bearer(req)))));
  app.post('/api/character', wrap(async (req, res) => res.json(await core.createCharacter(bearer(req), req.body))));

  const FILES = { '/': 'index.html', '/index.html': 'index.html', '/world.js': 'world.js', '/client.js': 'client.js', '/monitor': 'monitor.html', '/monitor.html': 'monitor.html' };
  for (const [route, file] of Object.entries(FILES)) {
    app.get(route, (_req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, file)); });
  }

  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  let lastCpu = process.cpuUsage(), lastStatsAt = Date.now();
  setInterval(() => {
    const t = Date.now(), sec = Math.max((t - lastStatsAt) / 1000, 0.001);
    lastStatsAt = t;
    const cpu = process.cpuUsage(lastCpu); lastCpu = process.cpuUsage();
    const c = core.counters, L = core.live, clients = io.engine.clientsCount;
    L.uploadMbps = Math.round((c.outBytes * 8) / 1e6 / sec * 100) / 100;
    L.perClientKBps = clients ? Math.round(c.outBytes / clients / 1024 / sec * 100) / 100 : 0;
    L.batchesPerSec = Math.round(c.batches / sec * 10) / 10;
    L.updatesInPerSec = Math.round(c.updatesIn / sec);
    L.avgBatchEntries = c.batches ? Math.round(c.entries / c.batches) : 0;
    L.cpuPercent = Math.round(((cpu.user + cpu.system) / 1000 / (sec * 1000)) * 1000) / 10;
    const mean = loopDelay.mean / 1e6, p99 = loopDelay.percentile(99) / 1e6;
    L.eventLoopLagMs = Number.isFinite(mean) ? Math.round(mean * 100) / 100 : 0;
    L.eventLoopLagP99Ms = Number.isFinite(p99) ? Math.round(p99 * 100) / 100 : 0;
    loopDelay.reset();
    c.outBytes = 0; c.batches = 0; c.updatesIn = 0; c.entries = 0;
  }, 1000);

  app.get('/health', (_req, res) => {
    const s = core.stats;
    res.set('Cache-Control', 'no-store');
    res.json({
      status: 'ok', storage: store.describe(), email: !!mailer, players: core.playerCount, spectators: core.spectatorCount, connections: io.engine.clientsCount,
      peakPlayers: s.peakPlayers, maxPlayers: core.config.maxPlayers, tickMs: core.config.tickMs, batchesSent: s.batchesSent,
      lastBatchEntries: s.lastBatchEntries, lastBatchBytes: s.lastBatchBytes, lastFlushMs: Math.round(s.lastFlushMs * 100) / 100,
      rejectedMoves: s.rejectedMoves, rateLimitedUpdates: s.rateLimitedUpdates, uptimeSec: Math.round((Date.now() - s.startedAt) / 1000),
      memoryMB: Math.round(process.memoryUsage().rss / 1048576), live: core.live,
    });
  });

  io.on('connection', async (socket) => {
    const auth = socket.handshake.auth || {};
    if (auth.spectator === true) {
      socket.emit('init', core.spectate());
      socket.on('disconnect', () => core.unspectate());
      return;
    }
    const username = await core.verify(auth.token).catch(() => null);
    if (!username) { socket.emit('auth_error', { error: 'Please log in again.' }); socket.disconnect(true); return; }
    let init;
    try { init = await core.connect(socket.id, username); } catch (e) { console.error(e); init = { error: 'Could not load your character.' }; }
    if (init.error) { socket.emit('auth_error', init); socket.disconnect(true); return; }
    socket.emit('init', init);
    socket.onAny((event, data) => { try { core.handle(socket.id, event, data); } catch (e) { console.error('[' + event + ']', e); } });
    socket.on('disconnect', () => { core.disconnect(socket.id).catch((e) => console.error(e)); });
  });

  core.startLoops();
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Keystone Realms listening on port ${PORT}. Storage: ${store.describe()}. Reset emails: ${mailer ? 'on' : 'off (set BREVO_API_KEY and MAIL_FROM)'}.`);
  });

  let closing = false;
  async function shutdown(sig) {
    if (closing) return;
    closing = true;
    console.log(sig, 'saving characters and shutting down…');
    core.stopLoops();
    setTimeout(() => process.exit(1), 8000).unref();
    try { await core.saveAll(); } catch (e) { console.error(e); }
    io.close(() => process.exit(0));
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) start().catch((e) => { console.error(e); process.exit(1); });
module.exports = { createCore, FileStore, PgStore, World };
