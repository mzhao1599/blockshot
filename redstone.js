// Note-block machine (pure, Node-testable): song events (song.js arrange) -> a buildable redstone machine.
//
// Design (dust-free, so nothing powers a neighbour by accident):
//   one line of cells, the "path", 1 block above the ground (y = 1), snaking through rows 4 blocks apart.
//   A path cell is a repeater (delay 1..4 ticks, facing along the path) or a solid block ("hub").
//   A repeater pointing into a hub powers it strongly; a strongly powered hub powers the note blocks touching it
//   and the next repeater, which takes its input from the hub. Solids never touch solids along the path.
//   Each step of the song is one hub: up to 2 note blocks on its sides (instrument block under each) and 1 on top
//   (the hub itself is that note's instrument block). Rests are repeaters in a row (4 ticks each at most).
//   Row ends: the corner cell is a solid (a repeater can't turn), so a corner is a hub or a plain block.
//   Start: a solid start block with an oak button on top and a sign in front. Press it and the song plays once.
// Rules the layout keeps (test/redstone.mjs checks them on the result with an independent power simulation):
//   a note block touches exactly one solid path cell (its hub) and has air above it; nothing else is powered.
import { BLOCKS } from './core.js';
import { INSTRUMENTS, TICK } from './song.js';

export const ROW_GAP = 4;          // rows of the path are this far apart (front notes of one row, back notes of the other, a gap between)
export const MAX_SIDE = 64;        // machine footprint limit (both ways), so it stays close to the player and its chunks stay loaded
const FLOOR = 'smooth_stone', PLAIN = 'smooth_stone';
// instrument blocks that can be a hub: full solid blocks that conduct redstone and don't fall (glowstone, glass and
// soul sand don't conduct; sand falls). Each one is played as a hub in the real-game test.
export const HUB_OK = new Set(['dirt', 'oak_planks', 'pumpkin', 'white_wool', 'clay', 'gold_block', 'packed_ice', 'bone_block', 'iron_block', 'emerald_block', 'hay_block', 'stone']);

// ---------- block records ----------
// key -> { java: { name, props }, bedrock: { name, states }, item (shopping list), view (palette id for the 3D view) }
const pal = id => BLOCKS.find(b => b.id === id);
const plain = id => {
  const b = pal(id);
  return { java: { name: 'minecraft:' + id, props: { ...(b?.states?.java ?? {}) } }, bedrock: { name: 'minecraft:' + (b?.bedrock ?? id), states: { ...(b?.states?.bedrock ?? {}) } }, item: id.replace(/_/g, ' '), view: b ? id : null };
};
const EXTRA = { // instrument blocks not in the photo palette (not full opaque cubes / they fall)
  sand: { java: { name: 'minecraft:sand', props: {} }, bedrock: { name: 'minecraft:sand', states: {} }, item: 'sand', view: 'sandstone', rgb: [219, 207, 163] },
  glass: { java: { name: 'minecraft:glass', props: {} }, bedrock: { name: 'minecraft:glass', states: {} }, item: 'glass', view: 'light_gray_concrete', rgb: [200, 225, 230] },
};
export const blockOf = id => EXTRA[id] ?? plain(id);

// model directions: e = +x, w = -x, s = +z (front, toward the player), n = -z
export const DIRS = { e: [1, 0], w: [-1, 0], s: [0, 1], n: [0, -1] };
const OPP = { e: 'w', w: 'e', s: 'n', n: 's' };
const BED_DIR = { s: 0, w: 1, n: 2, e: 3 }; // Bedrock repeater "direction" (proven in game: same meaning as Java facing)
const NAME = { s: 'south', w: 'west', n: 'north', e: 'east' };

// A repeater whose input is on side `from` (Java "facing" = the input side; output goes the other way).
export function repeater(from, delay) {
  return {
    java: { name: 'minecraft:repeater', props: { facing: NAME[from], delay: String(delay), locked: 'false', powered: 'false' } },
    bedrock: { name: 'minecraft:unpowered_repeater', states: { direction: BED_DIR[from], 'minecraft:cardinal_direction': NAME[from], repeater_delay: delay - 1 } },
    item: 'redstone repeater', view: 'smooth_stone', kind: 'repeater', from, delay,
  };
}
export const noteBlock = (inst, note) => ({
  java: { name: 'minecraft:note_block', props: { instrument: inst, note: String(note), powered: 'false' } },
  bedrock: { name: 'minecraft:noteblock', states: {} }, // Bedrock keeps the pitch in its block entity (see export-redstone.js)
  item: 'note block', view: 'note_block', kind: 'note', inst, note,
});
const BUTTON = { java: { name: 'minecraft:oak_button', props: { face: 'floor', facing: 'south', powered: 'false' } },
  bedrock: { name: 'minecraft:wooden_button', states: { facing_direction: 1, button_pressed_bit: false } }, item: 'oak button', view: 'oak_planks', kind: 'button' };
const SIGN = { java: { name: 'minecraft:oak_sign', props: { rotation: '0', waterlogged: 'false' } },
  bedrock: { name: 'minecraft:standing_sign', states: { ground_sign_direction: 0 } }, item: 'oak sign', view: 'oak_planks', kind: 'sign' };

// ---------- the path ----------
// Cell i of the snake for rows `w` cells long. d = rows back from the front (z is flipped at the end).
// Row r runs along x at d = 1 + 4r (left to right when r is even); between rows a column of 3 cells.
export function pathCell(i, w) {
  const per = w + ROW_GAP - 1, r = Math.floor(i / per), k = i % per, d0 = 1 + ROW_GAP * r, even = r % 2 === 0;
  if (k < w) return { x: even ? 1 + k : w - k, d: d0 };
  return { x: even ? w : 1, d: d0 + (k - w + 1) };
}
// direction from cell a to cell b, as a model direction (d grows toward the back = north)
const step = (a, b) => b.x > a.x ? 'e' : b.x < a.x ? 'w' : b.d > a.d ? 'n' : 's';

// Note slots of a hub at path cell i: side cells that touch no other path cell, then the top. -> [{ x, d, top }]
function slots(i, w, isPath) {
  const c = pathCell(i, w), used = new Set();
  if (i > 0) used.add(step(c, pathCell(i - 1, w)));
  used.add(step(c, pathCell(i + 1, w)));
  const out = [];
  for (const dir of ['s', 'n', 'e', 'w']) {
    if (used.has(dir)) continue;
    const [dx, dz] = DIRS[dir], x = c.x + dx, d = c.d - dz;
    if (x < 0 || d < 0 || isPath(x, d)) continue;
    if (Object.values(DIRS).some(([ex, ez]) => { const nx = x + ex, nd = d - ez; return !(nx === c.x && nd === c.d) && isPath(nx, nd); })) continue;
    out.push({ x, d });
  }
  return out;
}

// ---------- layout ----------
// arr: song.js arrange() result. -> machine (see bottom) or throws.
export function layoutMachine(arr, { title = 'Song', width } = {}) {
  const ev = arr.events;
  // cells needed if no corners: start + per event (repeaters for the gap + hub)
  let need = 1, prev = 0;
  for (const e of ev) { need += Math.ceil((e.tick - prev) / 4) + 1; prev = e.tick; }
  const w = width ?? Math.max(6, Math.min(MAX_SIDE - 2, Math.round(Math.sqrt(need * ROW_GAP))));
  const per = w + ROW_GAP - 1;
  const corner = i => { if (i <= 0) return false; const k = i % per; return k === w - 1 || k === 0; }; // row end, next row start
  const isPath = (x, d) => { // any cell of the (endless) snake
    if (x < 1 || x > w || d < 1) return false;
    const r = Math.floor((d - 1) / ROW_GAP), k = (d - 1) % ROW_GAP;
    return k === 0 || x === (r % 2 === 0 ? w : 1);
  };
  const kinds = [{ k: 'start' }]; // per path cell: start | rep (delay) | plain | hub (notes)
  let i = 0, T = 0, late = 0, lateMax = 0, dropped = 0, cut = 0;
  // Hub cells j > i for event e: the cells between are repeaters (corners among them plain), each 1..4 ticks.
  // -> candidates in order of preference: on time first, then the most notes fit, then the fewest cells.
  const capacity = (e, s) => Math.min(e.notes.length, s.length + (e.notes.some(x => HUB_OK.has(INSTRUMENTS[x.inst].block)) ? 1 : 0));
  function options(i, T, e) {
    const gap = e.tick - T, out = [];
    for (let j = i + 2; j < i + 2 + 4 * 64; j++) {
      if (corner(i + 1) || corner(j - 1) || corner(j + 1)) continue;
      let R = 0; for (let c = i + 1; c < j; c++) if (!corner(c)) R++;
      if (4 * R < gap) continue;                 // gap too long for these repeaters: go further
      const G = Math.max(gap, R);                // late only if forced cells need more ticks than the gap
      if (out.length && G > out[0].G + 1) break;
      const s = slots(j, w, isPath);
      out.push({ j, R, G, s, fit: capacity(e, s) });
    }
    return out.sort((a, b) => a.G - b.G || b.fit - a.fit || a.j - b.j);
  }
  for (const [n, e] of ev.entries()) {
    const gap = e.tick - T, opts = options(i, T, e);
    // look a few steps ahead: among equally good cells, take one that lets the next steps land on time, all notes in
    const good = opts.filter(o => o.G === opts[0].G && o.fit === opts[0].fit);
    const ok = (i, T, k, depth) => {
      const e = ev[k];
      if (!e || !depth) return true;
      return options(i, T, e).some(o => o.G === e.tick - T && o.fit === e.notes.length && ok(o.j, T + o.G, k + 1, depth - 1));
    };
    const best = good.find(o => ok(o.j, T + o.G, n + 1, 3)) ?? opts[0];
    const { j, R, G, s } = best;
    if (pathCell(j + 1, w).d + 1 > MAX_SIDE - 1) { cut = ev.length - n; break; } // the machine would get too deep
    if (G > gap) { late++; lateMax = Math.max(lateMax, G - gap); }
    let left = G, reps = R;
    for (let c = i + 1; c < j; c++) {
      if (corner(c)) { kinds[c] = { k: 'plain' }; continue; }
      const dl = Math.ceil(left / reps); kinds[c] = { k: 'rep', delay: dl }; left -= dl; reps--;
    }
    // top slot: a note whose instrument block can be the hub; the rest go to the sides
    const list = [...e.notes], top = list.findIndex(x => HUB_OK.has(INSTRUMENTS[x.inst].block));
    const topNote = top >= 0 ? list.splice(top, 1)[0] : null;
    const sides = list.slice(0, s.length);
    dropped += list.length - sides.length;
    T += G;
    kinds[j] = { k: 'hub', block: topNote ? INSTRUMENTS[topNote.inst].block : PLAIN, top: topNote, sides: sides.map((x, k) => ({ ...x, ...s[k] })), tick: T, want: e.tick };
    i = j;
  }
  return build(kinds, w, { title, ticks: T, late, lateMax, dropped, cut });
}

// kinds per path cell -> machine
function build(kinds, w, info) {
  const cells = []; // { x, y, d, b }
  const put = (x, y, d, b) => cells.push({ x, y, d, b });
  const notes = [];
  for (let i = 0; i < kinds.length; i++) {
    const c = pathCell(i, w), K = kinds[i];
    if (K.k === 'start') {
      put(c.x, 1, c.d, blockOf(PLAIN)); put(c.x, 2, c.d, BUTTON);
      put(c.x, 1, c.d - 1, SIGN); put(c.x, 0, c.d - 1, blockOf(FLOOR)); // sign in front of the start block on its own block, text toward the player
    } else if (K.k === 'rep') {
      put(c.x, 0, c.d, blockOf(FLOOR)); put(c.x, 1, c.d, repeater(step(c, pathCell(i - 1, w)), K.delay));
    } else if (K.k === 'plain') {
      put(c.x, 1, c.d, blockOf(PLAIN));
    } else {
      put(c.x, 1, c.d, blockOf(K.block));
      const tune = (n, x, y, d) => { put(x, y, d, noteBlock(n.inst, n.note)); notes.push({ x, y, d, inst: n.inst, note: n.note, pitch: n.pitch, tick: K.tick, want: K.want }); };
      if (K.top) tune(K.top, c.x, 2, c.d);
      for (const n of K.sides) { put(n.x, 0, n.d, blockOf(INSTRUMENTS[n.inst].block)); tune(n, n.x, 1, n.d); }
    }
  }
  const sx = w + 2, sy = 3, sz = Math.max(...cells.map(c => c.d)) + 2;
  const blocks = [], keyOf = new Map(), grid = new Int16Array(sx * sy * sz).fill(-1);
  for (const c of cells) {
    const key = JSON.stringify([c.b.java, c.b.bedrock]);
    if (!keyOf.has(key)) { keyOf.set(key, blocks.length); blocks.push(c.b); }
    const z = sz - 1 - c.d, p = (c.y * sz + z) * sx + c.x;
    if (grid[p] >= 0) throw new Error(`two blocks at ${c.x} ${c.y} ${z}`);
    grid[p] = keyOf.get(key);
  }
  const start = pathCell(0, w);
  return {
    sx, sy, sz, grid, blocks, width: w, ...info,
    notes: notes.map(n => ({ ...n, z: sz - 1 - n.d })),
    start: { x: start.x, y: 1, z: sz - 1 - start.d }, button: { x: start.x, y: 2, z: sz - 1 - start.d }, sign: { x: start.x, y: 1, z: sz - start.d },
    path: kinds.map((K, i) => ({ ...pathCell(i, w), z: sz - 1 - pathCell(i, w).d, k: K.k, delay: K.delay })),
  };
}

// ---------- materials ----------
export function materials(m) {
  const n = new Map();
  for (const b of m.grid) if (b >= 0) { const it = m.blocks[b].item; n.set(it, (n.get(it) || 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1]);
}

// ---------- 3D view ----------
// The view needs a palette-indexed grid (layer caps); the mesh is our own so repeaters, buttons and signs
// get their real thin shapes instead of full cubes.
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const SH = [0.72, 0.72, 1, 0.5, 0.86, 0.86];
const INST_RGB = id => EXTRA[id]?.rgb ?? pal(id)?.rgb ?? [150, 150, 150];
export function viewModel(m) {
  const idx = id => (pal(id) ?? pal('smooth_stone')).i, grid = new Int16Array(m.grid.length).fill(-1), counts = new Map();
  m.grid.forEach((b, p) => { if (b >= 0) { const v = idx(m.blocks[b].view ?? 'smooth_stone'); grid[p] = v; counts.set(v, (counts.get(v) || 0) + 1); } });
  return { sx: m.sx, sy: m.sy, sz: m.sz, grid, counts, total: [...counts.values()].reduce((a, b) => a + b, 0), lie: true }; // lie: framed from above (it is flat)
}
export function machineMesh(m) {
  const pos = [], col = [], uv = [], layerEnd = new Uint32Array(m.sy);
  const ox = m.sx / 2, oz = m.sz / 2;
  const box = (x0, y0, z0, x1, y1, z1, rgb) => {
    const F = [ // +x -x +y -y +z -z, corners counter-clockwise from outside
      [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]],
      [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]];
    F.forEach((f, k) => { for (const [x, y, z] of f) { pos.push(x - ox, y, z - oz); col.push(...rgb.map(c => lin(c * SH[k]))); } uv.push(0, 0, 1, 0, 1, 1, 0, 1); });
  };
  const DIR = DIRS;
  for (let y = 0; y < m.sy; y++) {
    for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
      const b = m.grid[(y * m.sz + z) * m.sx + x];
      if (b < 0) continue;
      const B = m.blocks[b];
      if (B.kind === 'repeater') {
        box(x, y, z, x + 1, y + 2 / 16, z + 1, [160, 160, 160]);
        const [fx, fz] = DIR[OPP[B.from]]; // two torches along the output direction; the back one moves with the delay
        for (const t of [0.25, -0.3 + 0.12 * (B.delay - 1)]) {
          const tx = x + 0.5 + fx * t, tz = z + 0.5 + fz * t;
          box(tx - 1 / 16, y + 2 / 16, tz - 1 / 16, tx + 1 / 16, y + 7 / 16, tz + 1 / 16, [190, 30, 20]);
        }
      } else if (B.kind === 'button') box(x + 5 / 16, y, z + 6 / 16, x + 11 / 16, y + 2 / 16, z + 10 / 16, [165, 134, 81]);
      else if (B.kind === 'sign') { box(x + 7 / 16, y, z + 7 / 16, x + 9 / 16, y + 9 / 16, z + 9 / 16, [110, 85, 50]); box(x, y + 9 / 16, z + 7 / 16, x + 1, y + 1, z + 9 / 16, [165, 134, 81]); }
      else box(x, y, z, x + 1, y + 1, z + 1, B.kind === 'note' ? [98, 63, 44] : INST_RGB(B.view === 'sandstone' ? 'sand' : B.view === 'light_gray_concrete' ? 'glass' : B.view));
    }
    layerEnd[y] = pos.length / 12 * 6;
  }
  const nq = pos.length / 12, nv = nq * 4, idx = nv > 65535 ? new Uint32Array(nq * 6) : new Uint16Array(nq * 6);
  for (let q = 0; q < nq; q++) { const a = q * 4; idx.set([a, a + 1, a + 2, a, a + 2, a + 3], q * 6); }
  return { pos: Float32Array.from(pos), col: Float32Array.from(col), uv: Float32Array.from(uv), idx, layerEnd };
}

// The sounds the machine makes, in order: [{ tick, inst, note, pitch }] (preview + tests)
export const playback = m => m.notes.map(({ tick, inst, note, pitch }) => ({ tick, inst, note, pitch })).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
export const seconds = m => m.ticks * TICK;
