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

  // ===================================================================== the wide world
  // 16 km east-west by 20 km north-south (about 320 km²). The Hollow Vale sits in the middle at (0, 0).
  const BOUNDS = { x: 8000, z: 10000 };
  const REGIONS = [
    { id: 'vale', name: 'Hollow Vale', x: 0, z: 0, lv: [1, 3], elev: 4, mtn: 0, grass: ['#4ea23a', '#5fb446', '#78c255'], trees: ['#5b3fa8', '#7350bf', '#1f7f74', '#2b9486', '#2f7d45', '#3c9a55'], forest: 0.45, species: ['mossling', 'gloomwisp'] },
    { id: 'brightmoor', story: 'thornback', name: 'Brightmoor', town: 'Millbrook', x: 2600, z: 400, lv: [3, 6], elev: 6, mtn: 0, grass: ['#6aa83a', '#86b843', '#a7c45a'], trees: ['#3f8f3a', '#5aa845', '#7cb84a', '#c9a23a'], forest: 0.32, species: ['mossling', 'thornback', 'sparkpup', 'sproutling'] },
    { id: 'saltmere', story: 'stormhound', name: 'Saltmere Coast', town: 'Saltmere', x: 600, z: 4000, lv: [5, 9], elev: 3, mtn: 0, grass: ['#5aa07a', '#6fb38a', '#9cc79a'], trees: ['#2c8a7e', '#3bb3a0', '#4f9e9a', '#6fc2b5'], forest: 0.28, species: ['gloomwisp', 'frostfawn', 'mossling', 'stormhound'] },
    { id: 'duskwood', story: 'shadekit', name: 'Duskwood', town: 'Lanternfall', x: -3200, z: 2600, lv: [8, 12], elev: 6, mtn: 0.1, grass: ['#3e5a3c', '#4a6a48', '#584e74'], trees: ['#4a3496', '#5b3fa8', '#3a2a70', '#2a5a5a'], forest: 0.75, species: ['shadekit', 'gloomwisp', 'inkshade', 'thornback'] },
    { id: 'ashen', story: 'emberkit', name: 'Ashen Reach', town: 'Cinderholt', x: -4300, z: -2300, lv: [11, 15], elev: 14, mtn: 0.35, grass: ['#6b625c', '#7a6e62', '#5a524c'], trees: ['#4a4040', '#5a4a40', '#8a5a3a'], forest: 0.14, species: ['emberkit', 'thornback', 'stormhound'] },
    { id: 'frostfell', story: 'frostfawn', name: 'Frostfell', town: 'Rimeguard', x: 800, z: -6500, lv: [14, 18], elev: 26, mtn: 0.45, grass: ['#dfe8f2', '#eef3fa', '#c9d6e6'], trees: ['#2f5f5a', '#3a6f6a', '#dfe9f4'], forest: 0.38, species: ['frostfawn', 'stormhound', 'runeowl'] },
    { id: 'starhollow', story: 'runeowl', name: 'Starhollow Heights', town: 'Starhollow', x: 4800, z: -3600, lv: [16, 20], elev: 34, mtn: 0.4, grass: ['#4f8f7a', '#5e9f8a', '#7a7ab8'], trees: ['#4a4fae', '#5a62c8', '#2f9e8f', '#9a6fd8'], forest: 0.42, species: ['runeowl', 'sparkpup', 'stormhound', 'gloomwisp'] },
  ];
  const REGION = Object.fromEntries(REGIONS.map((r) => [r.id, r]));
  // Roads (x, z points). The first four leave the Vale through mountain passes.
  const ROADS = [
    [[9, 85], [24, 118], [40, 175], [150, 900], [400, 2200], [600, 3985]],
    [[80, -2], [140, -6], [220, 0], [900, 150], [1800, 300], [2600, 385]],
    [[-12, -88], [-16, -140], [-30, -230], [100, -1500], [500, -3500], [800, -6485]],
    [[-38, 42], [-60, 60], [-110, 70], [-190, 60], [-2000, -900], [-4300, -2285]],
    [[600, 4000], [-1200, 3300], [-3200, 2615]],
    [[-3200, 2600], [-3600, 600], [-4300, -2300]],
    [[800, -6500], [3000, -5500], [4800, -3585]],
    [[2600, 400], [1800, 2200], [600, 4000]],
    [[2600, 400], [3800, -1500], [4800, -3600]],
  ];
  const SEA = { x: 2300, z: 5800, rx: 2700, rz: 1900 };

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
    if (r > 0.55) h += smooth(0.6, 1.02, r) * 38 * (0.7 + 0.6 * fbm(x * 0.03 + 9, z * 0.03)) * smooth(7, 30, exitDist(x, z));
    const dl = Math.hypot(x - LAKE.x, z - LAKE.z) / LAKE.r;
    h = lerp(h, -4.2, 1 - smooth(0.5, 1.15, dl));
    return h;
  }
  const FLATS = [
    { x: PLACES.town.x, z: PLACES.town.z, r: 32 },
    { x: PLACES.shrine.x, z: PLACES.shrine.z, r: 17 },
    { x: PLACES.smith.x, z: PLACES.smith.z, r: 12 },
  ].map((f) => Object.assign(f, { h: baseHeight(f.x, f.z) }));
  function valeHeight(x, z) {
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
  // Road segments with bounding boxes so distance checks stay cheap.
  const ROAD_SEGS = [];
  ROADS.forEach((p, ri) => { for (let i = 0; i < p.length - 1; i++) { const [ax, az] = p[i], [bx, bz] = p[i + 1]; ROAD_SEGS.push({ ri, i, ax, az, bx, bz, minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) }); } });
  /** Distance to the nearest road (gives up past `limit` metres). */
  function roadDist(x, z, limit = 400) {
    let m = limit;
    for (const s of ROAD_SEGS) {
      if (x < s.minX - m || x > s.maxX + m || z < s.minZ - m || z > s.maxZ + m) continue;
      m = Math.min(m, segDist(x, z, s.ax, s.az, s.bx, s.bz));
    }
    return m;
  }
  /** Distance to the parts of the four exit roads that climb through the Vale's rim. */
  function exitDist(x, z) {
    let m = 1e9;
    for (let ri = 0; ri < 4; ri++) { const p = ROADS[ri]; for (let i = 0; i < 3; i++) m = Math.min(m, segDist(x, z, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1])); }
    return m;
  }
  /** Height without towns or roads: rolling land, mountain ranges, the sea and the wall of peaks at the edge. */
  function wildHeight(x, z) {
    let elev = 0, mtn = 0, wsum = 0;
    for (const r of REGIONS) { const d = Math.hypot(x - r.x, z - r.z) / 2400, w = Math.exp(-d * d); elev += r.elev * w; mtn += r.mtn * w; wsum += w; }
    elev /= wsum || 1; mtn /= wsum || 1;
    let h = elev + (fbm(x * 0.00055 + 11, z * 0.00055 + 5) - 0.5) * 34 + (fbm(x * 0.003 + 2, z * 0.003 + 9) - 0.5) * 11 + (fbm(x * 0.021, z * 0.021) - 0.5) * 2.4;
    const ridge = 1 - Math.abs(2 * fbm(x * 0.0009 + 31, z * 0.0009 + 17) - 1);
    const mask = clamp(fbm(x * 0.0004 + 50, z * 0.0004 + 70) * 2.6 - 1.35 + mtn, 0, 1);
    const mount = ridge * ridge * ridge * mask * 140;
    const sx = (x - SEA.x) / SEA.rx, sz = (z - SEA.z) / SEA.rz, sd = Math.sqrt(sx * sx + sz * sz);
    const sea = (1 - smooth(0.85, 1.12, sd)) * 34;
    const edge = Math.min(BOUNDS.x - Math.abs(x), BOUNDS.z - Math.abs(z));
    const wall = (1 - smooth(60, 650, edge)) * (160 + 80 * fbm(x * 0.002, z * 0.002));
    const dv = Math.hypot(x, z);
    const shoulder = (1 - smooth(RIM * 1.3, 700, dv)) * 26;
    return { h, mount, sea, wall, shoulder };
  }
  function wildBlend(x, z) {
    const w = wildHeight(x, z), rd = roadDist(x, z, 220);
    const cut = 1 - smooth(14, 200, rd); // mountains part around roads
    let h = w.h + (w.mount + w.shoulder) * (1 - cut) - w.sea + w.wall;
    // the road bed: smooth, never under water (causeways cross lakes and inlets)
    const bed = Math.max(w.h - w.sea * 0.7, WATER_Y + 1.6);
    h = lerp(h, bed, 1 - smooth(3, 16, rd));
    return h;
  }
  const TOWNS = REGIONS.filter((r) => r.town).map((r) => ({ id: r.id, name: r.town, region: r.id, x: r.x, z: r.z, r: 60 }));
  for (const t of TOWNS) t.h = Math.max(wildBlend(t.x, t.z), WATER_Y + 3);
  function wideHeight(x, z) {
    let h = wildBlend(x, z);
    for (const t of TOWNS) {
      const d = Math.hypot(x - t.x, z - t.z) / t.r;
      if (d < 1.8) h = lerp(h, t.h, 1 - smooth(0.6, 1.8, d));
    }
    return h;
  }
  const VALE_IN = RIM * 1.05, VALE_OUT = RIM * 1.45;
  function heightAt(x, z) {
    const dv = Math.hypot(x, z);
    if (dv <= VALE_IN) return valeHeight(x, z);
    if (dv >= VALE_OUT) return wideHeight(x, z);
    return lerp(valeHeight(x, z), wideHeight(x, z), smooth(VALE_IN, VALE_OUT, dv));
  }
  function regionAt(x, z) {
    if (Math.hypot(x, z) < 1300) return REGION.vale;
    let best = REGIONS[1], bd = 1e18;
    for (const r of REGIONS) {
      if (r.id === 'vale') continue; const d = (x - r.x) ** 2 + (z - r.z) ** 2; if (d < bd) { bd = d; best = r; } }
    return best;
  }
  const MAX_SLOPE = 1.15;
  /** Can a character or monster stand here? */
  function walkable(x, z) {
    if (Math.abs(x) > BOUNDS.x - 40 || Math.abs(z) > BOUNDS.z - 40) return false;
    const px = (x - POND.x) / POND.rx, pz = (z - POND.z) / POND.rz;
    if (px * px + pz * pz <= 1) return false;
    const h = heightAt(x, z);
    const dv = Math.hypot(x, z);
    if (dv < VALE_OUT) {
      // Inside the Vale only Glasswater Lake is water; dips elsewhere are dry ground.
      if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r * 1.25 && h < WATER_Y - 0.5) return false;
    } else if (h < WATER_Y - 0.4) return false;
    const sl = Math.max(Math.abs(heightAt(x + 1.5, z) - h), Math.abs(heightAt(x, z + 1.5) - h)) / 1.5;
    return sl < MAX_SLOPE;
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

  // ---- Seeded random numbers so the server and every player build the same world
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // ---- Town layouts: an inn and cottages in a ring, leaving gaps where roads come in.
  const INNKEEPERS = {
    brightmoor: { id: 'inn_millbrook', name: 'Hesta Barrow', look: { robe: '#7a5a2a', trim: '#f5d76e', hat: '#5a3a1a', skin: '#e8c3a0' }, prey: 'thornback', count: 5 },
    saltmere: { id: 'inn_saltmere', name: 'Old Corwin', look: { robe: '#2f5f7a', trim: '#e8e4f0', hood: true, skin: '#c99a74', beard: '#e8e4f0' }, prey: 'stormhound', count: 4 },
    duskwood: { id: 'inn_lanternfall', name: 'Mirelle Vane', look: { robe: '#3a2a5a', trim: '#a983ff', hat: '#2a1a48', skin: '#d8b39a', lantern: true }, prey: 'shadekit', count: 5 },
    ashen: { id: 'inn_cinderholt', name: 'Garrick Coal', look: { robe: '#4a3a34', trim: '#e8733a', hood: true, skin: '#a87a5a' }, prey: 'emberkit', count: 5 },
    frostfell: { id: 'inn_rimeguard', name: 'Sigrun Ashe', look: { robe: '#dfe9f4', trim: '#5f8fbf', hat: '#9fc3e6', skin: '#f0d6c0' }, prey: 'frostfawn', count: 5 },
    starhollow: { id: 'inn_starhollow', name: 'Astra Quill', look: { robe: '#2e3c7c', trim: '#f5d76e', hat: '#1e2a5c', skin: '#e8c3a0', staff: '#f5d76e' }, prey: 'runeowl', count: 5 },
  };
  for (const t of TOWNS) {
    const R = rng(Math.abs(Math.round(t.x * 7 + t.z * 13)) + 99);
    // directions roads arrive from
    const roadAngles = [];
    for (const sg of ROAD_SEGS) for (const [ax, az, bx, bz] of [[sg.ax, sg.az, sg.bx, sg.bz], [sg.bx, sg.bz, sg.ax, sg.az]]) if (Math.hypot(ax - t.x, az - t.z) < 30) roadAngles.push(Math.atan2(bx - ax, bz - az));
    const free = (a) => roadAngles.every((r) => { let d = Math.abs(a - r) % (Math.PI * 2); if (d > Math.PI) d = Math.PI * 2 - d; return d > 0.55; });
    const slots = [];
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2 + 0.2; if (free(a)) slots.push(a); }
    t.buildings = slots.map((a, i) => {
      const r = i === 0 ? 26 : 22 + R() * 5;
      return { kind: i === 0 ? 'inn' : 'cottage', x: t.x + Math.sin(a) * r, z: t.z + Math.cos(a) * r, rot: a + Math.PI, a };
    });
    const inn = t.buildings[0];
    t.lamps = [0, 1, 2, 3, 4, 5].map((i) => { const a = (i / 6) * Math.PI * 2 + 0.5; return { x: t.x + Math.sin(a) * 11, z: t.z + Math.cos(a) * 11 }; }).filter((l) => free(Math.atan2(l.x - t.x, l.z - t.z)));
    const ik = INNKEEPERS[t.region];
    if (ik && inn) {
      NPCS[ik.id] = { name: ik.name, title: `${t.name} Inn`, x: t.x + Math.sin(inn.a) * 17, z: t.z + Math.cos(inn.a) * 17, look: ik.look, town: t.id };
    }
    OBJECTS['ws_' + t.id] = { name: `${t.name} Wayshrine`, x: t.x, z: t.z, r: 5, wayshrine: true, region: t.region };
  }
  // The summoning circle is the Vale's wayshrine. Wild wayshrines stand beside the roads.
  OBJECTS.hearth.wayshrine = true; OBJECTS.hearth.region = 'vale'; OBJECTS.hearth.travelName = 'Emberhollow (Summoning Circle)';
  const WILD_SHRINES = [['ws_southroad', 'Southroad Wayshrine', 0, 3], ['ws_eastway', 'Eastway Wayshrine', 1, 3], ['ws_northpass', 'Northpass Wayshrine', 2, 3], ['ws_westway', 'Westway Wayshrine', 3, 4],
    ['ws_fork', 'Brightmoor Fork Wayshrine', 7, 1], ['ws_glacier', 'Glacier Gate Wayshrine', 6, 1], ['ws_ridge', 'Cinder Ridge Wayshrine', 5, 1], ['ws_mire', 'Mire Road Wayshrine', 4, 1]];
  for (const [id, name, ri, pi] of WILD_SHRINES) {
    const [x, z] = ROADS[ri][pi], [nx, nz] = ROADS[ri][pi + 1] || ROADS[ri][pi - 1];
    const L = Math.hypot(nx - x, nz - z) || 1;
    const ox = (nz - z) / L * 9, oz = -(nx - x) / L * 9; // beside the road, not on it
    OBJECTS[id] = { name, x: x + ox, z: z + oz, r: 5, wayshrine: true, region: regionAt(x, z).id };
  }
  const WAYSHRINES = Object.keys(OBJECTS).filter((k) => OBJECTS[k].wayshrine);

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
      lore: 'A fox kit with a live coal in its tail. The first page of an Ember wizard\'s Book.' },
    sparkpup: { name: 'Sparkpup', rank: 'D', el: 'storm', hp: 300, pips: 2, summon: { hp: 240, dmg: [70, 95] }, moves: [{ name: 'Static Nip', pips: 0, dmg: [55, 75] }],
      lore: 'A storm pup that crackles when petted. The first page of a Tempest wizard\'s Book.' },
    frostfawn: { name: 'Frostfawn', rank: 'D', el: 'ice', hp: 320, pips: 2, summon: { hp: 300, dmg: [50, 70] }, moves: [{ name: 'Rime Kick', pips: 0, dmg: [45, 62] }],
      lore: 'A fawn with frost on its antlers. The first page of a Frost wizard\'s Book.' },
    sproutling: { name: 'Sproutling', rank: 'D', el: 'earth', hp: 320, pips: 2, summon: { hp: 290, dmg: [50, 70] }, moves: [{ name: 'Vine Slap', pips: 0, dmg: [45, 62] }, { name: 'Bloom', pips: 2, heal: 90 }],
      lore: 'A bud that learned to walk. The first page of a Verdant wizard\'s Book.' },
    shadekit: { name: 'Shadekit', rank: 'D', el: 'shadow', hp: 290, pips: 2, summon: { hp: 250, dmg: [60, 85] }, moves: [{ name: 'Night Claw', pips: 0, dmg: [50, 70] }],
      lore: 'A cat made of dusk with two lantern eyes. The first page of an Umbral wizard\'s Book.' },
    runeowl: { name: 'Runeowl', rank: 'D', el: 'arcane', hp: 290, pips: 2, summon: { hp: 250, dmg: [60, 85] }, moves: [{ name: 'Glyph Peck', pips: 0, dmg: [50, 70] }],
      lore: 'An owl whose feathers are written in runes. The first page of an Arcane wizard\'s Book.' },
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
    archivist: { name: 'The Archivist', rank: 'A', el: 'ink', hp: 1300, pips: 4, boss: true, unbindable: true, summon: { hp: 900, dmg: [150, 190] },
      moves: [{ name: 'Strike Through', pips: 0, dmg: [90, 115] }, { name: 'Footnote', pips: 2, dmg: [150, 180], drain: 0.4 }, { name: 'Erase', pips: 4, dmg: [150, 185], all: true }, { name: 'Rewrite', pips: 3, heal: 300 }],
      lore: 'He took every Book in the land and wrote himself into the sky. His quill never dries. Bring your whole party.' },
  };
  const BESTIARY = ['emberkit', 'sparkpup', 'frostfawn', 'sproutling', 'shadekit', 'runeowl', 'mossling', 'gloomwisp', 'thornback', 'stormhound', 'valewyrm', 'inkshade', 'archivist'];
  // The first summon your Book gives you matches your school.
  const STARTERS = {
    ember: { sp: 'emberkit', intro: 'A fox kit with a burning tail climbs out of the pages.' },
    tempest: { sp: 'sparkpup', intro: 'A crackling storm pup bounds out of the pages, sparks in its fur.' },
    frost: { sp: 'frostfawn', intro: 'A fawn with frosted antlers steps out of the pages on silent hooves.' },
    verdant: { sp: 'sproutling', intro: 'A little walking bud unfurls out of the pages and waves a leaf at you.' },
    umbral: { sp: 'shadekit', intro: 'A cat made of dusk slips out of the pages, its lantern eyes on you.' },
    arcane: { sp: 'runeowl', intro: 'An owl inked with glowing runes flutters up out of the pages.' },
  };
  const BIND_BASE = { F: 0.9, E: 0.78, D: 0.62, C: 0.46, B: 0.3, A: 0.15, S: 0 };
  const REWARD = { F: { xp: 40, gold: 8 }, E: { xp: 60, gold: 12 }, D: { xp: 90, gold: 18 }, C: { xp: 140, gold: 30 }, B: { xp: 420, gold: 120 }, A: { xp: 900, gold: 300 } };

  // Wild monster spawns (species, x, z). Inkbound only appear once someone has woken a Book.
  const SPAWNS = [
    ['mossling', 10, 55], ['mossling', -22, 64], ['mossling', 30, 64], ['mossling', -14, 48], ['gloomwisp', -14, 36],
    ['mossling', -40, 0], ['thornback', 20, 0], ['gloomwisp', -30, -30], ['thornback', 40, -30], ['mossling', 8, -20],
    ['gloomwisp', 60, 20], ['stormhound', 60, -70], ['stormhound', -60, -80], ['stormhound', 20, -66], ['thornback', -80, 40],
    ['gloomwisp', 90, 60], ['valewyrm', -58, 22], ['inkshade', -50, -45], ['inkshade', 36, -52], ['inkshade', 70, 50],
  ];
  const SPIRE = { x: 0, z: 0 };
  // Each region beyond the Vale gets its own monsters, tougher the farther you go. [species, x, z, level]
  (function regionSpawns() {
    const R = rng(4242);
    for (const reg of REGIONS) {
      const vale = reg.id === 'vale';
      let n = 0, guard = 0;
      while (n < (vale ? 14 : 22) && guard++ < 4000) {
        const a = R() * Math.PI * 2, d = vale ? 260 + R() * 1000 : 90 + Math.sqrt(R()) * 1500, x = reg.x + Math.sin(a) * d, z = reg.z + Math.cos(a) * d;
        if (regionAt(x, z) !== reg || !walkable(x, z) || heightAt(x, z) < WATER_Y + 0.5) continue;
        if (TOWNS.some((t) => Math.hypot(x - t.x, z - t.z) < 80)) continue;
        // pairs on the road, more out in the wilds
        const sp = reg.species[Math.floor(R() * reg.species.length)];
        const lv = reg.lv[0] + Math.floor(R() * (reg.lv[1] - reg.lv[0] + 1));
        SPAWNS.push([sp, Math.round(x), Math.round(z), lv]);
        n++;
      }
      // the main story's monsters always have a pack close to town
      if (reg.story) {
        let m = 0; guard = 0;
        while (m < 5 && guard++ < 3000) {
          const a = R() * Math.PI * 2, d = 130 + R() * 330, x = reg.x + Math.sin(a) * d, z = reg.z + Math.cos(a) * d;
          if (!walkable(x, z) || heightAt(x, z) < WATER_Y + 0.5 || roadDist(x, z, 20) < 12) continue;
          SPAWNS.push([reg.story, Math.round(x), Math.round(z), reg.lv[0] + Math.floor(R() * 2)]);
          m++;
        }
      }
    }
    // The Archivist waits at his Spire in Starhollow Heights.
    const sh = REGION.starhollow;
    for (let i = 0; i < 200; i++) {
      const x = sh.x + 520 + Math.sin(i) * i * 2, z = sh.z - 420 + Math.cos(i) * i * 2;
      if (walkable(x, z) && walkable(x + 4, z) && walkable(x, z + 4) && roadDist(x, z, 30) > 15) { SPIRE.x = Math.round(x); SPIRE.z = Math.round(z); break; }
    }
    SPAWNS.push(['archivist', SPIRE.x, SPIRE.z, 18]);
  })();

  // ===================================================================== progression
  const MAX_LEVEL = 20;
  /** Monsters above level 1 get more health, hit harder and give more rewards. */
  const mobScale = (lv) => ({ hp: 1 + 0.3 * ((lv || 1) - 1), dmg: 1 + 0.09 * ((lv || 1) - 1), reward: 1 + 0.25 * ((lv || 1) - 1) });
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

  // ===================================================================== the main story (Book One)
  // After Chapter I you follow the Archivist's trail through every region, ending at his Spire.
  QUESTS.free1.next = 'story2'; QUESTS.ink1.next = 'story2';
  const T_ = Object.fromEntries(TOWNS.map((t) => [t.region, t]));
  const at = (rid) => ({ x: T_[rid].x, z: T_[rid].z });
  const STORY = [
    ['story2', 'Chapter II · The Withered Fields', 'brightmoor', 'inn_millbrook', 'thornback', 4,
      'Take the east road out of the Vale to Millbrook in Brightmoor. Touch its wayshrine.',
      ['You\'re the one with the woken Book? Then you came at a bad time.', 'Our wheat turns to ink overnight. Black and dripping, like a page left in the rain. And the Thornbacks went mad the same week.', 'Something is writing on them. Put them down, four at least, and we\'ll see what they carry.'],
      'Defeat 4 ink-maddened Thornbacks in the fields around Millbrook.',
      ['They\'ve gone quiet. And look what was caught in one\'s spines.', '* A torn page in the Archivist\'s hand: "Saltmere. The tide keeps what I cannot."', 'Saltmere is down the south road. Go careful, wizard.']],
    ['story3', 'Chapter III · What the Tide Keeps', 'saltmere', 'inn_saltmere', 'stormhound', 4,
      'Follow the road south to Saltmere on the coast. Touch its wayshrine.',
      ['A page, you say? The tide brought something in a month back. A chest, sealed with ink.', 'Stormhounds circle it every night. Drive four of them off and we\'ll open it together.'],
      'Drive off 4 Stormhounds along the Saltmere shore.',
      ['* Inside the chest lies a quill as long as your arm, still wet.', 'That\'s his. The Archivist\'s own quill. And there\'s writing on the lid: "Lanternfall keeps my lamps."', 'Lanternfall is in Duskwood, west along the coast road. Mind the dark.']],
    ['story4', 'Chapter IV · Lanterns in Duskwood', 'duskwood', 'inn_lanternfall', 'shadekit', 5,
      'Take the coast road west into Duskwood and find Lanternfall. Touch its wayshrine.',
      ['Hide that quill before the forest smells it. Our lanterns burn with ink now, and the Shadekits drink the light.', 'Every one of them has a line of his writing on its fur. Unwrite five and the woods might breathe again.'],
      'Defeat 5 ink-touched Shadekits in Duskwood.',
      ['The lanterns burn clean. Thank you.', '* One Shadekit dropped a scorched map of the Ashen Reach. A library is circled in red: the Ash Archive.', 'Cinderholt is north of here, up through the ash. He burns books there to keep his own pages warm.']],
    ['story5', 'Chapter V · The Ash Archive', 'ashen', 'inn_cinderholt', 'emberkit', 5,
      'Climb north into the Ashen Reach to Cinderholt. Touch its wayshrine.',
      ['The library on that map? It\'s real. Smoke has poured out of it for a hundred years.', 'The Emberkits guard it now. Fire answers to him out here. Break their hold, five of them, and the doors will open.'],
      'Defeat 5 Emberkits guarding the Ash Archive.',
      ['* Among the cinders lies one page that would not burn. It belongs to your Book, torn out long ago.', '* As you touch it, your Book glows and a name burns across the cover: RIMEGUARD.', 'North, then. Past the glacier, into Frostfell. Take the westway road back and the north pass. Dress warm.']],
    ['story6', 'Chapter VI · Frost on the Spine', 'frostfell', 'inn_rimeguard', 'frostfawn', 5,
      'Travel north to Rimeguard in Frostfell. Touch its wayshrine.',
      ['Rimeguard watches the Spine, the long mountain. The Archivist\'s tower stood on it once, before he carried it away to Starhollow.', 'The Frostfawns carry the old keys in their antlers. Free five of them from his ink and the key will show itself.'],
      'Free 5 Frostfawns from the Archivist\'s ink.',
      ['* A key of clear ice, carved with an open eye, rests in the snow.', 'That opens his Spire. Starhollow Heights, east along the glacier road. That is where this ends.']],
    ['story7', 'Chapter VII · The Last Page', 'starhollow', 'inn_starhollow', 'runeowl', 4,
      'Follow the glacier road east to Starhollow Heights. Touch its wayshrine.',
      ['I\'ve watched his Spire for years. Every night he writes a little more of the sky away.', 'The Runeowls guard the stair. Clear four of them, then climb and face him. Do not go alone.'],
      'Clear 4 Runeowls guarding the Spire stair.',
      null],
  ];
  STORY.forEach(([id, title, rid, inn, prey, count, reach, brief, hunt, report], i) => {
    const steps = [
      { type: 'interact', obj: 'ws_' + rid, text: reach },
      { type: 'talk', npc: inn, text: `Speak with ${NPCS[inn].name} at the ${T_[rid].name} Inn.`, say: brief },
      { type: 'event', event: 'win:' + prey, count, text: hunt, at: at(rid) },
    ];
    if (report) steps.push({ type: 'talk', npc: inn, text: `Return to ${NPCS[inn].name} in ${T_[rid].name}.`, say: report });
    else {
      steps.push({ type: 'event', event: 'win:archivist', count: 1, text: 'Climb to the Archivist\'s Spire and defeat the Archivist. Bring your whole party.', at: SPIRE });
      steps.push({ type: 'talk', npc: inn, text: `Return to ${NPCS[inn].name} in Starhollow.`, say: ['The sky... it\'s coming back, star by star.', '* The Archivist\'s quill cracks in two. Far away, every stolen Book in the land shakes itself awake.'],
        sayBy: { free: ['Captain Ilsa\'s Free Wizards will sing about this in every town. You did it.'], inkbound: ['Maren wanted his ink. Now there is none left to want. Perhaps she is finally free of it too.'] } });
    }
    QUESTS[id] = { title, main: true, region: rid, next: STORY[i + 1] ? STORY[i + 1][0] : null, chapter: i + 2,
      reward: i === STORY.length - 1 ? { xp: 3000, gold: 1500, cosmetic: 'back_wings' } : { xp: 400 + i * 350, gold: 150 + i * 80 }, steps };
  });

  for (const t of TOWNS) {
    const ik = INNKEEPERS[t.region];
    if (!ik) continue;
    const reg = REGION[t.region], sp = SPECIES[ik.prey];
    QUESTS['bounty_' + t.region] = {
      title: `${t.name} Bounty`, giver: ik.id, needBook: true, region: t.region,
      reward: { xp: 200 + reg.lv[0] * 90, gold: 60 + reg.lv[0] * 25 },
      offer: [`Welcome to ${t.name}, traveller. Rooms are cheap, trouble is not.`, `${sp.name}s keep raiding the roads of ${reg.name}. Defeat ${ik.count} of them and the bounty is yours.`],
      thanks: [`${ik.count} ${sp.name}s! The roads of ${reg.name} owe you. Here's the bounty, and a meal on the house.`],
      steps: [
        { type: 'event', event: 'win:' + ik.prey, count: ik.count, text: `Defeat ${ik.count} ${sp.name}s around ${t.name} (${reg.name}, level ${reg.lv[0]}-${reg.lv[1]}).` },
        { type: 'talk', npc: ik.id, text: `Collect the bounty from ${ik.name} at the ${t.name} Inn.` },
      ],
    };
  }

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
    mount_pony: { slot: 'mount', name: 'Traveller\'s Pony', style: 'pony', cost: 0, starter: true },
    mount_horse: { slot: 'mount', name: 'Ashen Horse', style: 'horse', cost: 400 },
    mount_stag: { slot: 'mount', name: 'Vale Stag', style: 'stag', cost: 0, from: 'Quest: What Sleeps in Glasswater' },
    mount_wolf: { slot: 'mount', name: 'Storm Wolf', style: 'wolf', cost: 0, from: 'Very rare drop: Stormhound' },
  };
  const COSMETIC_SLOTS = ['hat', 'robe', 'staff', 'back', 'pet', 'mount'];
  const MOUNT_SPEED = 2.6; // times walking speed (the world is big)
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
    BOUNDS, REGIONS, REGION, ROADS, TOWNS, SEA, WAYSHRINES, INNKEEPERS, SPIRE, roadDist, regionAt, rng, mobScale, VALE_OUT,
    RANKS, SCHOOLS, CARDS, SPECIES, STARTERS, BESTIARY, BIND_BASE, REWARD, SPAWNS,
    MAX_LEVEL, MAX_SLOTS, UPGRADES, QUESTS, SHOP,
    COSMETICS, COSMETIC_SLOTS, MOUNT_SPEED, DROPS, DYES, DYE_COST, defaultLook, HOUSES, FURNITURE, MAX_FURNITURE,
    clamp, lerp, smooth, fbm, heightAt, pathDist, walkable,
    xpToNext, maxHp, levelDamage, slots, summonStats, deckFor, cardInfo,
  };
});
