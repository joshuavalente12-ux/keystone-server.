/*
 * world.js — shared by the server (Node) and the game page (browser).
 * Terrain shape, places, NPCs, spell schools, cards, monsters, quests and the level curve.
 * Change numbers here and both sides stay in sync.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.World = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ===================================================================== terrain
  const RIM = 132;
  const WATER_Y = -1.1;
  const LAKE = { x: -58, z: 22, r: 24 };
  // The little pond beside Emberhollow square (an ellipse you can't walk into).
  const POND = { x: -13, z: 86, rx: 5, rz: 3.3 };
  // Where every wizard appears when they log in: the south edge of the square, facing the summoning circle.
  const SPAWN = { x: 0, z: 87 };
  const PLACES = {
    town: { x: 0, z: 78, name: 'Emberhollow' },
    shrine: { x: -12, z: -88, name: 'Sunken Shrine' },
    smith: { x: 82, z: -8, name: "Vesk's Wagon" },
    lake: { x: -58, z: 22, name: 'Glasswater Lake' },
    sleeper: { x: 36, z: -116, name: 'The Sleeper' },
  };
  const PATHS = [
    [[0, 78], [4, 40], [-6, 0], [-14, -40], [-12, -78]],
    [[0, 78], [30, 50], [62, 18], [80, -2]],
    [[0, 78], [-24, 58], [-38, 42]],
  ];

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function hash(x, z) { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); }
  function vnoise(x, z) {
    const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
    const a = hash(xi, zi), b = hash(xi + 1, zi), c = hash(xi, zi + 1), d = hash(xi + 1, zi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, z) { let t = 0, a = 1, f = 1, n = 0; for (let i = 0; i < 4; i++) { t += vnoise(x * f, z * f) * a; n += a; a *= 0.5; f *= 2.03; } return t / n; }
  function baseHeight(x, z) {
    let h = (fbm(x * 0.017 + 3.1, z * 0.017 + 7.3) - 0.5) * 15 + (fbm(x * 0.08, z * 0.08) - 0.5) * 1.8;
    const r = Math.hypot(x, z) / RIM;
    h += smooth(0.6, 1.02, r) * 38 * (0.7 + 0.6 * fbm(x * 0.03 + 9, z * 0.03));
    const dl = Math.hypot(x - LAKE.x, z - LAKE.z) / LAKE.r;
    h = lerp(h, -4.2, 1 - smooth(0.5, 1.15, dl));
    return h;
  }
  const FLATS = [
    { x: PLACES.town.x, z: PLACES.town.z, r: 32 },
    { x: PLACES.shrine.x, z: PLACES.shrine.z, r: 17 },
    { x: PLACES.smith.x, z: PLACES.smith.z, r: 12 },
  ].map((f) => Object.assign(f, { h: baseHeight(f.x, f.z) }));
  function heightAt(x, z) {
    let h = baseHeight(x, z);
    for (const f of FLATS) { const d = Math.hypot(x - f.x, z - f.z) / f.r; if (d < 1.4) h = lerp(h, f.h, 1 - smooth(0.55, 1.4, d)); }
    return h;
  }
  function segDist(px, pz, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az, t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz), 0, 1);
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  }
  function pathDist(x, z) {
    let m = 1e9;
    for (const p of PATHS) for (let i = 0; i < p.length - 1; i++) m = Math.min(m, segDist(x, z, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]));
    return m;
  }
  /** Can a character or monster stand here? */
  function walkable(x, z) {
    const h = heightAt(x, z);
    const px = (x - POND.x) / POND.rx, pz = (z - POND.z) / POND.rz;
    return Math.hypot(x, z) < RIM - 8 && h < 15 && h > WATER_Y - 0.5 && px * px + pz * pz > 1;
  }

  // ===================================================================== people + objects
  const NPCS = {
    maren: { name: 'Elder Maren', title: 'Village elder', x: 6.2, z: 80.5, look: { robe: '#6b6a78', trim: '#c9b48a', hat: '#4a4858', beard: '#e8e4f0', staff: '#93b8ff' } },
    tomas: { name: 'Guard Tomas', title: 'Emberhollow watch', x: -6.5, z: 83.2, look: { robe: '#5a3a2a', trim: '#c9b48a', hood: true, staff: '#e8823a' } },
    oda: { name: 'Oda the Fisher', title: 'Glasswater Lake', x: -36, z: 41, look: { robe: '#3d6f8c', trim: '#e8e4f0', hat: '#2f5068', skin: '#c99a74' } },
    vesk: { name: 'Vesk the Smith', title: 'Black market', x: 83.6, z: -8.2, look: { robe: '#2a2230', trim: '#7a3a2a', hood: true, skin: '#a87a5a', lantern: true } },
    ilsa: { name: 'Captain Ilsa', title: 'Free Wizards', x: -3, z: 72, look: { robe: '#2f5f9a', trim: '#e6c35c', hat: '#1f3f6a', staff: '#e6c35c' }, faction: 'free' },
    pell: { name: 'Pell the Tailor', title: 'Hats, robes and dyes', x: 11, z: 72, look: { robe: '#9a3a6a', trim: '#f5d76e', hat: '#6a2448', skin: '#e8c3a0' } },
    brann: { name: 'Brann the Carpenter', title: 'Houses and furniture', x: 12, z: 86, look: { robe: '#7a5a3a', trim: '#c9b48a', hood: true, skin: '#c99a74' } },
  };
  const OBJECTS = {
    shrine_book: { name: 'The Book of Summoning', x: -12, z: -88, r: 6 },
    hearth: { name: 'Summoning circle', x: 0, z: 78, r: 6 },
    housedoor: { name: 'Hearthdoor (your house)', x: -14, z: 74, r: 4 },
    sleeper: { name: 'The Sleeper', x: 36, z: -116, r: 44 },
    sig1: { name: 'Sigil stone', x: -78, z: -30, r: 4, sigil: true },
    sig2: { name: 'Sigil stone', x: 50, z: 62, r: 4, sigil: true },
  };
  const SPHERE_SPOTS = [[-30, 30], [24, 20], [-40, -20], [12, -40], [50, -50], [-62, -58], [78, 34], [-74, 52], [26, 88], [-30, -96], [84, -40], [-90, 8]];
  // Move pickups off the high rim and out of the lake so everyone can reach them.
  function settle(x, z) {
    let px = x, pz = z;
    while ((heightAt(px, pz) > 11 || heightAt(px, pz) < WATER_Y + 0.3) && Math.hypot(px, pz) > 20) { px *= 0.93; pz *= 0.93; }
    return { x: px, z: pz };
  }
  const SPHERES = SPHERE_SPOTS.map(([x, z], i) => Object.assign({ id: 'ap' + i }, settle(x, z)));
  for (const k of ['sig1', 'sig2']) Object.assign(OBJECTS[k], settle(OBJECTS[k].x, OBJECTS[k].z));

  // ===================================================================== magic
  const RANKS = { F: '#a9adb5', E: '#79d18a', D: '#6aaaf2', C: '#bb8af2', B: '#f2a64a', A: '#f26a6a', S: '#f5d76e' };
  const SCHOOLS = {
    ember: { name: 'Ember', color: '#e8733a', accuracy: 0.75, blurb: 'Fire. Big damage and burns that keep hurting.' },
    tempest: { name: 'Tempest', color: '#5fb8ff', accuracy: 0.7, blurb: 'Storm. The hardest hits, but spells miss more.' },
    frost: { name: 'Frost', color: '#9fe3ff', accuracy: 0.8, blurb: 'Ice. Tough wards that keep you and friends alive.' },
    verdant: { name: 'Verdant', color: '#7fd36a', accuracy: 0.9, blurb: 'Life. Healing for the whole party.' },
    umbral: { name: 'Umbral', color: '#a98bff', accuracy: 0.85, blurb: 'Shadow. Steals health and weakens enemies.' },
    arcane: { name: 'Arcane', color: '#f5d76e', accuracy: 0.85, blurb: 'Runes. Strikes every enemy at once.' },
  };

  /*
   * Card fields: name, pips (cost), school, kind (attack | heal | ward | focus | hex | bind | summon),
   * dmg [min, max], heal, ward (fraction blocked), drain (fraction healed back), burn [dmg, rounds],
   * all (hits every enemy / heals or wards every ally), lvl (level it unlocks at).
   */
  const CARDS = {
    // Everyone (needs the Book)
    bolt: { name: 'Arcane Bolt', pips: 0, school: 'any', kind: 'attack', dmg: [30, 45], text: 'A free, reliable spark.' },
    ward: { name: 'Ward', pips: 1, school: 'any', kind: 'ward', ward: 0.5, text: 'The next hit on you is halved.' },
    focus: { name: 'Focus', pips: 1, school: 'any', kind: 'focus', text: 'Your next spell deals +35%.' },
    mend: { name: 'Mend', pips: 2, school: 'any', kind: 'heal', heal: 140, text: 'Heal yourself 140.' },
    bind: { name: 'Bind', pips: 2, school: 'any', kind: 'bind', text: 'Seal a monster under 40% health into your Book.' },
    // Ember
    cinder: { name: 'Cinder Dart', pips: 1, school: 'ember', kind: 'attack', dmg: [75, 110], lvl: 1, text: '75–110 fire damage.' },
    flamefox: { name: 'Flame Fox', pips: 3, school: 'ember', kind: 'attack', dmg: [190, 250], lvl: 3, text: '190–250 fire damage.' },
    pyre: { name: 'Pyre', pips: 4, school: 'ember', kind: 'attack', dmg: [130, 160], burn: [70, 3], lvl: 6, text: '130–160 now, then 70 a round for 3 rounds.' },
    phoenix: { name: 'Phoenix Rite', pips: 6, school: 'ember', kind: 'attack', dmg: [430, 520], lvl: 10, text: '430–520 fire damage.' },
    // Tempest
    jolt: { name: 'Static Jolt', pips: 1, school: 'tempest', kind: 'attack', dmg: [85, 125], lvl: 1, text: '85–125 storm damage.' },
    ram: { name: 'Thunder Ram', pips: 3, school: 'tempest', kind: 'attack', dmg: [240, 300], lvl: 3, text: '240–300 storm damage.' },
    gale: { name: 'Gale Lash', pips: 4, school: 'tempest', kind: 'attack', dmg: [150, 190], all: true, lvl: 6, text: '150–190 to every enemy.' },
    skyfury: { name: 'Sky Fury', pips: 6, school: 'tempest', kind: 'attack', dmg: [560, 650], lvl: 10, text: '560–650 storm damage.' },
    // Frost
    shard: { name: 'Ice Shard', pips: 1, school: 'frost', kind: 'attack', dmg: [65, 95], lvl: 1, text: '65–95 frost damage.' },
    rime: { name: 'Rime Ward', pips: 2, school: 'frost', kind: 'ward', ward: 0.7, all: true, lvl: 3, text: 'Every ally blocks 70% of their next hit.' },
    glacier: { name: 'Glacier', pips: 4, school: 'frost', kind: 'attack', dmg: [250, 300], lvl: 6, text: '250–300 frost damage.' },
    colossus: { name: 'Rime Colossus', pips: 6, school: 'frost', kind: 'attack', dmg: [400, 470], lvl: 10, text: '400–470 frost damage.' },
    // Verdant
    thorn: { name: 'Thorn Snap', pips: 1, school: 'verdant', kind: 'attack', dmg: [60, 90], lvl: 1, text: '60–90 life damage.' },
    bloom: { name: 'Bloom', pips: 2, school: 'verdant', kind: 'heal', heal: 180, all: true, lvl: 3, text: 'Heal every ally 180.' },
    rootbash: { name: 'Root Bash', pips: 4, school: 'verdant', kind: 'attack', dmg: [230, 280], lvl: 6, text: '230–280 life damage.' },
    grove: { name: 'Grove Heart', pips: 6, school: 'verdant', kind: 'heal', heal: 520, all: true, lvl: 10, text: 'Heal every ally 520.' },
    // Umbral
    bite: { name: 'Shade Bite', pips: 1, school: 'umbral', kind: 'attack', dmg: [60, 90], drain: 0.5, lvl: 1, text: '60–90 damage, heal half of it.' },
    drainhex: { name: 'Drain Hex', pips: 3, school: 'umbral', kind: 'hex', dmg: [110, 140], lvl: 3, text: '110–140 damage and the enemy hits 30% softer for 2 rounds.' },
    wraith: { name: 'Wraith Call', pips: 4, school: 'umbral', kind: 'attack', dmg: [270, 320], drain: 0.5, lvl: 6, text: '270–320 damage, heal half of it.' },
    nightbloom: { name: 'Night Bloom', pips: 6, school: 'umbral', kind: 'attack', dmg: [450, 520], lvl: 10, text: '450–520 shadow damage.' },
    // Arcane
    mirror: { name: 'Mirror Bolt', pips: 1, school: 'arcane', kind: 'attack', dmg: [70, 100], lvl: 1, text: '70–100 arcane damage.' },
    runeshield: { name: 'Rune Shield', pips: 2, school: 'arcane', kind: 'ward', ward: 0.45, all: true, lvl: 3, text: 'Every ally blocks 45% of their next hit.' },
    golem: { name: 'Golem Strike', pips: 4, school: 'arcane', kind: 'attack', dmg: [280, 330], lvl: 6, text: '280–330 arcane damage.' },
    starfall: { name: 'Starfall', pips: 6, school: 'arcane', kind: 'attack', dmg: [300, 360], all: true, lvl: 10, text: '300–360 to every enemy.' },
  };

  // ===================================================================== monsters
  /*
   * hp: health as a wild monster. moves: what it casts in duels.
   * summon: { hp, dmg } when it fights for you. pips: summon card cost.
   */
  const SPECIES = {
    emberkit: { name: 'Emberkit', rank: 'D', el: 'fire', hp: 300, pips: 2, summon: { hp: 260, dmg: [60, 85] }, moves: [{ name: 'Ember Bite', pips: 0, dmg: [50, 70] }],
      lore: 'A fox kit with a live coal in its tail. It answers the first call of any newly woken Book.' },
    mossling: { name: 'Mossling', rank: 'F', el: 'earth', hp: 180, pips: 1, summon: { hp: 170, dmg: [30, 45] },
      moves: [{ name: 'Tackle', pips: 0, dmg: [32, 48] }, { name: 'Mossy Mend', pips: 2, heal: 80 }],
      lore: 'Soft, round and mostly moss. Herds of them roll down the vale after rain.' },
    gloomwisp: { name: 'Gloomwisp', rank: 'E', el: 'shadow', hp: 240, pips: 2, summon: { hp: 200, dmg: [45, 65] },
      moves: [{ name: 'Flicker', pips: 0, dmg: [38, 55] }, { name: 'Gloom', pips: 2, dmg: [85, 110] }, { name: 'Hex', pips: 1, hex: true, dmg: [20, 30] }],
      lore: 'A flicker of dusk that drifts toward lost things. It weakens whatever it touches.' },
    thornback: { name: 'Thornback', rank: 'D', el: 'earth', hp: 380, pips: 2, summon: { hp: 380, dmg: [45, 60] },
      moves: [{ name: 'Shell Bash', pips: 0, dmg: [45, 62] }, { name: 'Spike Shell', pips: 2, ward: 0.6 }, { name: 'Quake', pips: 4, dmg: [120, 150], all: true }],
      lore: 'Slow, stubborn and armoured in thorns. Hits back harder than it hits first.' },
    stormhound: { name: 'Stormhound', rank: 'C', el: 'storm', hp: 560, pips: 3, summon: { hp: 420, dmg: [90, 120] },
      moves: [{ name: 'Snap', pips: 0, dmg: [60, 80] }, { name: 'Thunder Fang', pips: 2, dmg: [140, 175] }, { name: 'Howl', pips: 4, dmg: [180, 220] }],
      lore: 'Runs the high ridges before a storm. Always strikes first.' },
    valewyrm: { name: 'Vale Wyrm', rank: 'B', el: 'water', hp: 1600, pips: 4, boss: true, summon: { hp: 800, dmg: [140, 180] },
      moves: [{ name: 'Coil', pips: 0, dmg: [80, 100] }, { name: 'Tidal Coil', pips: 3, dmg: [220, 260] }, { name: 'Maelstrom', pips: 5, dmg: [170, 210], all: true }, { name: 'Deep Mend', pips: 3, heal: 260 }],
      lore: 'The old serpent of Glasswater Lake. Bring friends.' },
    inkshade: { name: 'Inkbound Shade', rank: 'C', el: 'ink', hp: 620, pips: 3, unbindable: true, summon: { hp: 400, dmg: [90, 120] },
      moves: [{ name: 'Ink Lash', pips: 0, dmg: [65, 85] }, { name: 'Unwrite', pips: 2, dmg: [150, 180], drain: 0.5 }, { name: 'Black Page', pips: 4, dmg: [140, 170], all: true }],
      lore: 'A servant of the Archivist, written into being. No free Book can bind it.' },
  };
  const BESTIARY = ['emberkit', 'mossling', 'gloomwisp', 'thornback', 'stormhound', 'valewyrm', 'inkshade'];
  const BIND_BASE = { F: 0.9, E: 0.78, D: 0.62, C: 0.46, B: 0.3, A: 0.15, S: 0 };
  const REWARD = { F: { xp: 40, gold: 8 }, E: { xp: 60, gold: 12 }, D: { xp: 90, gold: 18 }, C: { xp: 140, gold: 30 }, B: { xp: 420, gold: 120 } };

  // Wild monster spawns (species, x, z). Inkbound only appear once someone has woken a Book.
  const SPAWNS = [
    ['mossling', 10, 55], ['mossling', -22, 64], ['mossling', 30, 64], ['mossling', -14, 48], ['gloomwisp', -14, 36],
    ['mossling', -40, 0], ['thornback', 20, 0], ['gloomwisp', -30, -30], ['thornback', 40, -30], ['mossling', 8, -20],
    ['gloomwisp', 60, 20], ['stormhound', 60, -70], ['stormhound', -60, -80], ['stormhound', 20, -66], ['thornback', -80, 40],
    ['gloomwisp', 90, 60], ['valewyrm', -58, 22], ['inkshade', -50, -45], ['inkshade', 36, -52], ['inkshade', 70, 50],
  ];

  // ===================================================================== progression
  const MAX_LEVEL = 20;
  const xpToNext = (lvl) => Math.round(120 * Math.pow(lvl, 1.45));
  const maxHp = (lvl) => 450 + 55 * (lvl - 1);
  const levelDamage = (lvl) => 1 + 0.04 * (lvl - 1);
  const MAX_SLOTS = 5;
  function slots(ch) {
    let n = 1;
    if (ch.level >= 4) n++;
    if (ch.level >= 8) n++;
    if (ch.taken && ch.taken.sig1) n++;
    if (ch.taken && ch.taken.sig2) n++;
    if (ch.taken && ch.taken.sig_shop) n++;
    return Math.min(MAX_SLOTS, n);
  }
  const UPGRADES = [
    { key: 'vigor', name: 'Vigor', cost: 2, max: 3, desc: '+20% summon health' },
    { key: 'fang', name: 'Fang', cost: 2, max: 3, desc: '+20% summon damage' },
  ];
  function summonStats(s) {
    const b = SPECIES[s.sp].summon, m = s.hc ? 1.3 : 1;
    const up = s.up || {};
    return {
      hp: Math.round(b.hp * (1 + 0.2 * (up.vigor || 0)) * m),
      dmg: [Math.round(b.dmg[0] * (1 + 0.2 * (up.fang || 0)) * m), Math.round(b.dmg[1] * (1 + 0.2 * (up.fang || 0)) * m)],
    };
  }
  /** The cards a character duels with. Summon cards come from the team. */
  function deckFor(ch) {
    if (!ch.hasBook) return [];
    const deck = ['bolt', 'bolt', 'ward', 'focus', 'mend', 'bind'];
    for (const [key, c] of Object.entries(CARDS)) {
      if (c.school === ch.school && ch.level >= (c.lvl || 1)) deck.push(key, key);
    }
    for (const s of ch.team || []) deck.push('summon:' + s.uid);
    return deck;
  }
  function cardInfo(key, ch) {
    if (key.startsWith('summon:')) {
      const uid = Number(key.slice(7));
      const s = (ch.team || []).find((x) => x.uid === uid);
      if (!s) return null;
      const sp = SPECIES[s.sp], st = summonStats(s);
      return { name: 'Summon ' + sp.name, pips: sp.pips, school: 'summon', kind: 'summon', uid, sp: s.sp, rank: sp.rank, hc: !!s.hc,
        text: `Calls ${sp.name} to fight beside you. ${st.hp} health, hits for ${st.dmg[0]}–${st.dmg[1]} each round.` };
    }
    return CARDS[key] ? Object.assign({ key }, CARDS[key]) : null;
  }

  // ===================================================================== quests
  /*
   * Step types: talk (npc), interact (object id), event (event key + count), choose (npc dialog with choice).
   * Events: win:any, win:<species>, bind, sphere.
   */
  const QUESTS = {
    main1: { title: 'The Book of Summoning', main: true, giver: 'maren', reward: { xp: 300, gold: 100, cosmetic: 'back_book' }, steps: [
      { type: 'talk', npc: 'maren', text: 'Talk to Elder Maren at the summoning circle in the square.' },
      { type: 'interact', obj: 'shrine_book', text: 'Find the Book of Summoning in the Sunken Shrine, north along the old road.' },
      { type: 'event', event: 'win:any', count: 2, text: 'Win 2 duels against wild monsters.' },
      { type: 'event', event: 'bind', count: 1, text: 'Weaken a wild monster below 40%, then play Bind.' },
      { type: 'choose', npc: 'maren', text: 'Return to Elder Maren.' },
    ] },
    free1: { title: 'Ink in the Vale', faction: 'free', giver: 'ilsa', reward: { xp: 450, gold: 160, cosmetic: 'pet_kit' }, steps: [
      { type: 'event', event: 'win:inkshade', count: 3, text: 'Defeat 3 Inkbound Shades. They hunt in pairs, so bring friends.' },
      { type: 'talk', npc: 'ilsa', text: 'Report to Captain Ilsa in Emberhollow.' },
    ] },
    ink1: { title: "The Archivist's Errand", faction: 'inkbound', giver: 'maren', reward: { xp: 450, gold: 160, cosmetic: 'pet_kit' }, steps: [
      { type: 'event', event: 'win:stormhound', count: 3, text: 'Defeat 3 Stormhounds on the high ridges for the Archivist.' },
      { type: 'talk', npc: 'maren', text: 'Report to Maren.' },
    ] },
    moss: { title: 'Moss on the Road', giver: 'tomas', reward: { xp: 120, gold: 60, cosmetic: 'hat_moss' }, needBook: true, steps: [
      { type: 'event', event: 'win:mossling', count: 4, text: 'Defeat 4 Mosslings on the roads around Emberhollow.' },
      { type: 'talk', npc: 'tomas', text: 'Tell Guard Tomas the road is clear.' },
    ] },
    spheres: { title: 'Shiny Things', giver: 'vesk', reward: { xp: 100, gold: 90 }, steps: [
      { type: 'event', event: 'sphere', count: 3, text: 'Find 3 glowing AP spheres around the vale.' },
      { type: 'talk', npc: 'vesk', text: 'Show Vesk what you found.' },
    ] },
    wyrm: { title: 'What Sleeps in Glasswater', giver: 'oda', reward: { xp: 600, gold: 300, cosmetic: 'mount_stag', furniture: 'trophy' }, needBook: true, steps: [
      { type: 'event', event: 'win:valewyrm', count: 1, text: 'Defeat the Vale Wyrm in Glasswater Lake. It takes a party.' },
      { type: 'talk', npc: 'oda', text: 'Tell Oda the lake is safe.' },
    ] },
  };

  // ===================================================================== cosmetics (look only, no stats)
  /*
   * slot: hat | robe | staff | back | pet | mount. style tells the game page how to draw it.
   * cost: gold at Pell's (0 = cannot be bought). from: where else it drops or is given.
   */
  const COSMETICS = {
    hat_none: { slot: 'hat', name: 'No hat', style: 'none', cost: 0, starter: true },
    hat_pointed: { slot: 'hat', name: 'Apprentice Point', style: 'pointed', cost: 0, starter: true },
    hat_hood: { slot: 'hat', name: 'Traveller Hood', style: 'hood', cost: 0, starter: true },
    hat_wide: { slot: 'hat', name: 'Wide Brim', style: 'wide', cost: 60 },
    hat_crown: { slot: 'hat', name: 'Circlet of Stars', style: 'crown', cost: 240 },
    hat_horned: { slot: 'hat', name: 'Horned Helm', style: 'horned', cost: 180 },
    hat_moss: { slot: 'hat', name: 'Mossy Cap', style: 'moss', cost: 0, from: 'Quest: Moss on the Road' },
    hat_ink: { slot: 'hat', name: 'Ink-Stained Hood', style: 'inkhood', cost: 0, from: 'Rare drop: Inkbound Shade' },
    robe_plain: { slot: 'robe', name: 'Student Robe', style: 'robe', cost: 0, starter: true },
    robe_long: { slot: 'robe', name: 'Long Coat', style: 'long', cost: 90 },
    robe_mantle: { slot: 'robe', name: 'Elder Mantle', style: 'mantle', cost: 200 },
    robe_wyrm: { slot: 'robe', name: 'Wyrmscale Mantle', style: 'scale', cost: 0, from: 'Drop: Vale Wyrm' },
    staff_none: { slot: 'staff', name: 'No staff', style: 'none', cost: 0, starter: true },
    staff_oak: { slot: 'staff', name: 'Oak Staff', style: 'oak', cost: 0, starter: true },
    staff_crystal: { slot: 'staff', name: 'Crystal Staff', style: 'crystal', cost: 150 },
    staff_ember: { slot: 'staff', name: 'Emberbrand', style: 'ember', cost: 260 },
    staff_bone: { slot: 'staff', name: 'Bone Rod', style: 'bone', cost: 0, from: 'Rare drop: Stormhound' },
    back_none: { slot: 'back', name: 'Nothing', style: 'none', cost: 0, starter: true },
    back_cape: { slot: 'back', name: 'Travel Cape', style: 'cape', cost: 80 },
    back_book: { slot: 'back', name: 'Orbiting Tome', style: 'book', cost: 0, from: 'Quest: The Book of Summoning' },
    back_wings: { slot: 'back', name: 'Gossamer Wings', style: 'wings', cost: 600 },
    pet_none: { slot: 'pet', name: 'No pet', style: 'none', cost: 0, starter: true },
    pet_owl: { slot: 'pet', name: 'Snow Owl', style: 'owl', cost: 220 },
    pet_puff: { slot: 'pet', name: 'Moss Puff', style: 'puff', cost: 120 },
    pet_wisp: { slot: 'pet', name: 'Lantern Wisp', style: 'wisp', cost: 0, from: 'Rare drop: Gloomwisp' },
    pet_kit: { slot: 'pet', name: 'Emberkit Pup', style: 'kit', cost: 0, from: 'Quest: Ink in the Vale / The Archivist\'s Errand' },
    mount_none: { slot: 'mount', name: 'On foot', style: 'none', cost: 0, starter: true },
    mount_horse: { slot: 'mount', name: 'Ashen Horse', style: 'horse', cost: 400 },
    mount_stag: { slot: 'mount', name: 'Vale Stag', style: 'stag', cost: 0, from: 'Quest: What Sleeps in Glasswater' },
    mount_wolf: { slot: 'mount', name: 'Storm Wolf', style: 'wolf', cost: 0, from: 'Very rare drop: Stormhound' },
  };
  const COSMETIC_SLOTS = ['hat', 'robe', 'staff', 'back', 'pet', 'mount'];
  const MOUNT_SPEED = 1.7; // times walking speed
  /** Monster drops: species -> [[cosmetic id, chance]] */
  const DROPS = {
    inkshade: [['hat_ink', 0.12]],
    stormhound: [['staff_bone', 0.1], ['mount_wolf', 0.03]],
    gloomwisp: [['pet_wisp', 0.08]],
    valewyrm: [['robe_wyrm', 0.5]],
  };
  const DYES = ['#2c3f73', '#6b2a2a', '#2f6b3a', '#5a3a7a', '#1a1a22', '#e8e4f0', '#c98a3a', '#3d6f8c', '#9a3a6a', '#7a7a82', '#e6c35c', '#b5562f', '#4f7a3c', '#f2a64a', '#7fe3ff', '#ff8fb5'];
  const DYE_COST = 15;
  function defaultLook(school) {
    return {
      hat: 'hat_pointed', robe: 'robe_plain', staff: 'staff_oak', back: 'back_none', pet: 'pet_none', mount: 'mount_none',
      robeColor: '#2c3f73', trimColor: '#e6c35c', hatColor: SCHOOLS[school] ? SCHOOLS[school].color : '#2c3f73',
    };
  }

  // ===================================================================== housing
  /** Interiors are private spaces; size is the floor in metres. */
  const HOUSES = {
    cottage: { name: 'Hearth Cottage', w: 14, d: 12, cost: 0, wall: '#b59a74', floor: '#7a5a3a', roof: '#6b2a2a', blurb: 'Your starter home: one cosy room.' },
    manor: { name: 'Lakeside Manor', w: 24, d: 18, cost: 2500, wall: '#d8cbb0', floor: '#5a4030', roof: '#2f5068', blurb: 'Big and bright, room for a party.' },
    tower: { name: 'Starwatch Tower', w: 18, d: 18, cost: 6000, wall: '#6d6878', floor: '#3a3448', roof: '#2a2440', blurb: 'A round wizard tower floor under the stars.' },
  };
  const FURNITURE = {
    bed: { name: 'Feather Bed', cost: 120, w: 2, d: 3 },
    table: { name: 'Oak Table', cost: 60, w: 2, d: 1.2 },
    chair: { name: 'Oak Chair', cost: 25, w: 0.7, d: 0.7 },
    stool: { name: 'Stool', cost: 15, w: 0.6, d: 0.6 },
    bookshelf: { name: 'Bookshelf', cost: 90, w: 2, d: 0.6 },
    rug: { name: 'Woven Rug', cost: 40, w: 3, d: 2 },
    lantern: { name: 'Standing Lantern', cost: 35, w: 0.5, d: 0.5 },
    plant: { name: 'Potted Fern', cost: 20, w: 0.6, d: 0.6 },
    chest: { name: 'Storage Chest', cost: 50, w: 1.2, d: 0.7 },
    banner: { name: 'Wall Banner', cost: 45, w: 1.2, d: 0.2 },
    fireplace: { name: 'Stone Fireplace', cost: 200, w: 2.4, d: 1 },
    cauldron: { name: 'Bubbling Cauldron', cost: 140, w: 1.2, d: 1.2 },
    dummy: { name: 'Training Dummy', cost: 70, w: 0.8, d: 0.8 },
    crystal: { name: 'Glow Crystal', cost: 110, w: 0.8, d: 0.8 },
    statue: { name: 'Wizard Statue', cost: 300, w: 1, d: 1 },
    barrel: { name: 'Barrel', cost: 20, w: 0.8, d: 0.8 },
    flowers: { name: 'Flower Bed', cost: 30, w: 1.5, d: 0.6 },
    desk: { name: 'Scribe Desk', cost: 95, w: 1.6, d: 0.8 },
    orrery: { name: 'Brass Orrery', cost: 420, w: 1.2, d: 1.2 },
    trophy: { name: 'Monster Trophy', cost: 0, w: 1, d: 1, from: 'Defeat the Vale Wyrm' },
  };
  const MAX_FURNITURE = 80;

  const SHOP = [
    { id: 'ap', name: 'AP Sphere', desc: 'Spend in your Book to make a summon stronger.', cost: 40 },
    { id: 'tonic', name: 'Hearth Tonic', desc: 'Restores all your health.', cost: 20 },
    { id: 'sigil', name: 'Smuggled Sigil Stone', desc: '+1 summon slot. Only one for sale.', cost: 250, once: 'sig_shop' },
  ];

  return {
    RIM, WATER_Y, LAKE, POND, SPAWN, PLACES, PATHS, FLATS, NPCS, OBJECTS, SPHERES,
    RANKS, SCHOOLS, CARDS, SPECIES, BESTIARY, BIND_BASE, REWARD, SPAWNS,
    MAX_LEVEL, MAX_SLOTS, UPGRADES, QUESTS, SHOP,
    COSMETICS, COSMETIC_SLOTS, MOUNT_SPEED, DROPS, DYES, DYE_COST, defaultLook, HOUSES, FURNITURE, MAX_FURNITURE,
    clamp, lerp, smooth, fbm, heightAt, pathDist, walkable,
    xpToNext, maxHp, levelDamage, slots, summonStats, deckFor, cardInfo,
  };
});
