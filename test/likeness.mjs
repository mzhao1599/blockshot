// Checks the likeness pieces in core.js: exact LUT matching, statue shape, island removal, mask cleanup.
import { BLOCKS, PALETTES, matcher, matchBlocks, voxelizeStatue, removeIslands, cleanMask, inflate, oklab } from '../core.js';
let bad = 0;
const ok = (c, msg) => { if (!c) { bad++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// 1. LUT matcher == brute force, for every palette, on random colors plus dithered (out of gamut) ones
for (const key of Object.keys(PALETTES)) {
  const set = BLOCKS.filter(PALETTES[key].ok), M = matcher(key);
  let diff = 0;
  for (let i = 0; i < 20000; i++) {
    let lab = oklab(rnd() * 255, rnd() * 255, rnd() * 255);
    if (i % 4 === 0) lab = lab.map(v => v + (rnd() - 0.5) * 0.3);
    let best = null, bd = Infinity;
    for (const b of set) { const d = (lab[0] - b.lab[0]) ** 2 + (lab[1] - b.lab[1]) ** 2 + (lab[2] - b.lab[2]) ** 2 + (b.noise * 0.4) ** 2; if (d < bd) { bd = d; best = b; } }
    const got = BLOCKS[M.SI[M.nearest(...lab)]];
    if (got !== best) { const d = (lab[0] - got.lab[0]) ** 2 + (lab[1] - got.lab[1]) ** 2 + (lab[2] - got.lab[2]) ** 2 + (got.noise * 0.4) ** 2; if (Math.abs(d - bd) > 1e-6) diff++; }
  }
  ok(diff === 0, `LUT match exact for palette ${key} (${diff} of 20000 differ)`);
}

// 2. statue: a disc with a thin 1-px "leg"; both sides of the center plane, closed, leg kept
const w = 31, h = 40, mask = new Uint8Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - 15) ** 2 + (y - 15) ** 2 <= 144 || (x === 15 && y >= 27 && y < 38)) mask[y * w + x] = 1;
mask[2 * w + 2] = 1; // a speck
cleanMask(mask, w, h);
ok(!mask[2 * w + 2], 'cleanMask drops a 1-px speck');
ok(mask[36 * w + 15] === 1, 'cleanMask keeps a 1-px wide leg');
const blocks = new Int16Array(w * h).map((_, p) => mask[p] ? 1 : -1), dark = new Int16Array(w * h).map((_, p) => mask[p] ? 2 : -1);
const shape = inflate(mask, w, h);
ok(shape.half[15 * w + 15] > shape.half[15 * w + 4] && shape.half[15 * w + 4] > shape.half[36 * w + 15] - 1, 'inflate: centre thicker than rim, leg thin');
const m = voxelizeStatue({ blocks, dark, depth: null, mask, shape, w, h, scale: 1, solid: false });
const col = (x, y) => { const zs = []; for (let z = 0; z < m.sz; z++) if (m.grid[(y * m.sz + z) * m.sx + x] >= 0) zs.push(z); return zs; };
const c = col(15, h - 1 - 15);
ok(c.length >= 2 && c[0] < m.sz / 2 && c[c.length - 1] > m.sz / 2 - 1, `centre column spans both sides of the plane (z ${c[0]}..${c[c.length - 1]} of ${m.sz})`);
ok(col(15, h - 1 - 36).length >= 1, 'leg column has blocks');
ok(m.grid.some(b => b === 2) && m.grid.some(b => b === 1), 'front uses front colors, back uses dark colors');
// closed: every air cell 6-adjacent to the outside flood never touches a block interior cavity from outside... check no hole: flood air from outside, count reachable air next to interior-only cells
const solid = voxelizeStatue({ blocks, dark, depth: null, mask, shape, w, h, scale: 1, solid: true });
const seen = new Uint8Array(m.grid.length), st = [];
const idx = (x, y, z) => (y * m.sz + z) * m.sx + x;
for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++)
  if ((x === 0 || y === 0 || z === 0 || x === m.sx - 1 || y === m.sy - 1 || z === m.sz - 1) && m.grid[idx(x, y, z)] < 0) { seen[idx(x, y, z)] = 1; st.push([x, y, z]); }
while (st.length) {
  const [x, y, z] = st.pop();
  for (const [a, b, d] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    const X = x + a, Y = y + b, Z = z + d;
    if (X < 0 || Y < 0 || Z < 0 || X >= m.sx || Y >= m.sy || Z >= m.sz) continue;
    const i = idx(X, Y, Z);
    if (!seen[i] && m.grid[i] < 0) { seen[i] = 1; st.push([X, Y, Z]); }
  }
}
let leak = 0; for (let i = 0; i < m.grid.length; i++) if (seen[i] && solid.grid[i] >= 0) leak++;
ok(leak === 0, `hollow statue is closed: outside air never reaches the solid body (${leak} leaks); ${m.total} vs ${solid.total} solid blocks`);

// 3. islands: the biggest part stays, a 3-block floater goes, a big second part stays
const I = { sx: 20, sy: 10, sz: 10, grid: new Int16Array(2000).fill(-1), counts: new Map(), total: 0 };
const set = (x, y, z) => { I.grid[(y * 10 + z) * 20 + x] = 5; };
for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) set(x, y, 0);            // 64
for (let x = 12; x < 18; x++) for (let y = 0; y < 4; y++) set(x, y, 0);          // 24 (big enough)
set(10, 9, 9); set(11, 9, 9); set(11, 9, 8);                                     // 3 floating
removeIslands(I);
ok(I.total === 88 && I.counts.get(5) === 88, `removeIslands keeps 64 + 24, drops the 3-block floater (total ${I.total})`);
// 4. relief step: a part starting one block above its neighbor touches it only along an edge; it stays
const R = { sx: 4, sy: 1, sz: 30, grid: new Int16Array(120).fill(-1), counts: new Map(), total: 0 };
for (let z = 2; z < 30; z++) R.grid[z * 4 + 0] = 5;   // tall column, z 2..29 (28)
R.grid[1 * 4 + 1] = 5;                                // low neighbor at z 1 only: edge contact
removeIslands(R);
const left = R.grid.filter(b => b >= 0).length;
ok(left === 29, `removeIslands keeps edge-touching relief steps (${left} of 29 left)`);
process.exit(bad ? 1 : 0);
