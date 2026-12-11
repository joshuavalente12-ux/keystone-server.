'use strict';

/**
 * Online co-op relay for Keystone Arcade web games (first user: Godbreaker).
 *
 *  - Lives on its own Socket.IO namespace, /coop, so it never touches Keystone Realms' login or world.
 *  - 2-player rooms with 5-letter codes. The host's game runs the world; this server only passes
 *    messages between the two players.
 *  - The host decides when the room can be joined (`lock`). Godbreaker opens it only while the host
 *    is at the Crossroads hub, so nobody can drop in halfway through a realm.
 *
 * Client events:  host {game} -> ack {code}     join {code, game} -> ack {ok, err}
 *                 lock {open}                    m <any>  (relayed to the other player as `m`)
 * Server events:  peer {}  (to host when a friend joins)     left {host}  (partner disconnected)
 */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I mix-ups
const ROOM_MAX_AGE_MS = 12 * 3600 * 1000;

module.exports = function attachCoop(io, opts = {}) {
  const nsp = io.of('/coop');
  const rooms = new Map();
  const maxRooms = opts.maxRooms || 200;

  function newCode() {
    for (let k = 0; k < 50; k++) {
      let c = '';
      for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      if (!rooms.has(c)) return c;
    }
    return null;
  }
  const cleanCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  const cleanGame = (v) => String(v || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);

  nsp.on('connection', (socket) => {
    let code = null;
    // token bucket: ~120 messages per second, enough for 20 Hz player state + 10 Hz world snapshots + events
    let budget = 120, last = Date.now();
    const allow = () => {
      const t = Date.now();
      budget = Math.min(120, budget + (t - last) * 0.12);
      last = t;
      if (budget < 1) return false;
      budget -= 1;
      return true;
    };

    socket.on('host', (d, ack) => {
      if (typeof ack !== 'function') return;
      if (code) return ack({ error: 'Already in a room.' });
      if (rooms.size >= maxRooms) return ack({ error: 'The co-op server is full right now. Try again soon.' });
      const c = newCode();
      if (!c) return ack({ error: 'Could not make a room. Try again.' });
      rooms.set(c, { host: socket.id, guest: null, open: true, game: cleanGame(d && d.game), created: Date.now() });
      code = c;
      ack({ code: c });
    });

    socket.on('lock', (d) => {
      const r = code && rooms.get(code);
      if (r && r.host === socket.id) r.open = !!(d && d.open);
    });

    socket.on('join', (d, ack) => {
      if (typeof ack !== 'function') return;
      if (code) return ack({ ok: false, err: 'Already in a room.' });
      const c = cleanCode(d && d.code);
      const r = rooms.get(c);
      if (!r) return ack({ ok: false, err: 'No game found with that code.' });
      const game = cleanGame(d && d.game);
      if (r.game && game && r.game !== game) return ack({ ok: false, err: 'That code is for a different game.' });
      if (r.guest) return ack({ ok: false, err: 'That game already has 2 players.' });
      if (!r.open) return ack({ ok: false, err: 'Your friend is inside a realm right now. You can join when they are back at the Crossroads.' });
      r.guest = socket.id;
      code = c;
      nsp.to(r.host).emit('peer', {});
      ack({ ok: true });
    });

    socket.on('m', (d) => {
      if (!code || !allow()) return;
      const r = rooms.get(code);
      if (!r) return;
      const to = r.host === socket.id ? r.guest : r.host;
      if (to) nsp.to(to).emit('m', d);
    });

    socket.on('disconnect', () => {
      if (!code) return;
      const r = rooms.get(code);
      if (!r) return;
      if (r.host === socket.id) {
        if (r.guest) nsp.to(r.guest).emit('left', { host: true });
        rooms.delete(code);
      } else if (r.guest === socket.id) {
        r.guest = null;
        nsp.to(r.host).emit('left', { host: false });
      }
    });
  });

  const sweep = setInterval(() => {
    const t = Date.now();
    for (const [c, r] of rooms) if (t - r.created > ROOM_MAX_AGE_MS) rooms.delete(c);
  }, 10 * 60 * 1000);
  if (sweep.unref) sweep.unref();

  return { rooms, nsp };
};
