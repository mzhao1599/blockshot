// Writes the no-mod game exports for several test models plus the expected voxels (by block id) for check_game.py.
// usage: node test/make-game.mjs <outdir>
import { BLOCKS, matchBlocks, voxelize, voxelizeStatue, inflate, paletteFor } from '../core.js';
import { shapeModel, setCorners, stairCode, decode, HALF } from '../shapes.js';
import { blockOk, halfOk, DEFAULT_TARGET } from '../gamever.js';
// TARGET=<gamever.js target id, or a Java version> limits blocks to ones that exist there (default: newest, all blocks).
const T = process.env.TARGET;
const POOL = BLOCKS.filter(b => !T || blockOk(T, b)).map(b => b.i);
import { exportDatapack, datapackInfo } from '../export-java.js';
import { exportMcpack, exportMcstructure } from '../export-bedrock.js';
import { buildSlug, javaState, bedrockState } from '../export-common.js';
import { writeFileSync, mkdirSync, readFileSync } from 'fs';

const out = process.argv[2];
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;

// sparse random model with asymmetric markers: red at (0,top,front), blue at (max x, 0, back)
function model(sx, sy, sz, fill, pick) {
  const grid = new Int16Array(sx * sy * sz).fill(-1);
  for (let i = 0; i < grid.length; i++) if (rnd() < fill) grid[i] = pick();
  const red = BLOCKS.find(b => b.id === 'red_concrete').i, blue = BLOCKS.find(b => b.id === 'blue_concrete').i;
  grid[((sy - 1) * sz + sz - 1) * sx + 0] = red;
  grid[(0 * sz + 0) * sx + sx - 1] = blue;
  const counts = new Map(); let total = 0;
  for (const b of grid) if (b >= 0) { counts.set(b, (counts.get(b) || 0) + 1); total++; }
  return { sx, sy, sz, grid, total, counts };
}
const any = () => POOL[Math.floor(rnd() * POOL.length)];

// a block carrying the W1 fields (bedrock id + states), to prove both are passed through
// (deepslate really has axis on Java / pillar_axis on Bedrock, so the game test checks it too)
const quartz = BLOCKS.find(b => b.id === 'deepslate');
const cases = {
  small: [model(7, 5, 5, 0.5, any), {}],
  wide: [model(97, 30, 5, 0.3, any), { name: 'Wide Dog!' }],        // > 48 and > 64 on x
  deep: [model(9, 12, 130, 0.2, any), { clearAir: true }],           // > 64 on z, air written
  tall: [model(3, 300, 2, 0.6, any), {}],                            // > 256 on y
  air: [model(20, 10, 60, 0.3, any), { name: 'air', clearAir: true }], // > 48 on z, air written (game test)
  states: [model(50, 6, 4, 0.5, () => quartz.i), { name: 'pillars' }],
  palette: [row(BLOCKS.map(b => b.i)), { name: 'every block' }],   // one of EVERY palette block: checks each id
  halves: [halves(), { name: 'halves' }],                          // every slab/stair kind, facing, half and corner
  shaped: [shapedStatue(), { name: 'shaped statue' }],             // a hollow statue smoothed by shapeModel, > 48 wide
  picked: [picked(), { name: 'picked' }],                          // w5b-infra: the app's path for TARGET
  picked_relief: [picked(true), { name: 'picked relief' }],        // w5b-infra: the same in relief mode
  // w17: what a first-time visitor gets: the app's default palette (cheap) at DEFAULT_TARGET, smooth on, whatever TARGET is
  default: [picked(false, 'cheap', DEFAULT_TARGET), { name: 'default statue' }],
  default_relief: [picked(true, 'cheap', DEFAULT_TARGET), { name: 'default relief' }],
};
for (const k of ['default', 'default_relief']) if (!cases[k][0].shape?.some(s => s)) throw new Error(k + ': no slabs or stairs, so it proves nothing about smooth edges');
function counted(m) { const counts = new Map(); let total = 0; for (const b of m.grid) if (b >= 0) { counts.set(b, (counts.get(b) || 0) + 1); total++; } return Object.assign(m, { counts, total }); }
// Every family with half blocks, once each: a row of lone stairs (4 facings x 2 halves) and both slabs; then, in
// oak and stone, rings of stairs facing out and in around a block, both halves, so the game's corner rule makes
// inner_left/right and outer_left/right stairs. Stair corners come from setCorners (Java's rule).
function halves() {
  const fams = BLOCKS.filter(b => HALF[b.i] && (!T || blockOk(T, b) && halfOk(T, HALF[b.i])));
  const sx = 2 + 2 * 10, sz = 2 * fams.length + 12, sy = 2;
  const grid = new Int16Array(sx * sy * sz).fill(-1), shape = new Uint8Array(grid.length);
  const set = (x, y, z, b, s) => { const i = (y * sz + z) * sx + x; grid[i] = b; shape[i] = s; };
  fams.forEach((B, r) => {
    const z = 2 * r, b = B.i;
    set(0, 0, z, b, 1); set(2, 1, z, b, 2); // bottom slab on the ground, top slab in the air
    if (HALF[b].stairs) for (let f = 0; f < 4; f++) for (let h = 0; h < 2; h++) set(4 + 2 * (f * 2 + h), h, z, b, stairCode(f, h));
  });
  const z0 = 2 * fams.length + 1;
  [['oak_planks', 1], ['stone', 7], ['cobblestone', 13]].forEach(([fid, x0], k) => {
    const b = BLOCKS.find(B => B.id === fid).i;
    for (const [h, out] of [[0, 1], [1, 0]].map(([h, o]) => [k === 1 ? 1 - h : h, k === 2 ? 1 - o : o])) {
      const cz = z0 + 1 + h * 5, cx = x0 + 1;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) { set(cx, h, cz, b, 0); continue; }
        // facing away from the centre (out) or toward it; corners pick the x direction
        const f = dx ? (dx > 0 ? 1 : 3) : (dz > 0 ? 2 : 0), g = out ? f : (f + 2) & 3;
        set(cx + dx, h, cz + dz, b, stairCode(g, h));
      }
    }
  });
  const m = counted({ sx, sy, sz, grid, shape });
  setCorners(m);
  const seen = new Set(); for (const s of shape) if (s > 2) { const d = decode(s); seen.add(d.half + ':' + d.corner); }
  if (seen.size !== 10) throw new Error('halves case misses a corner kind: ' + [...seen]);
  return m;
}
// A hollow statue (round body, two ears) in stone, oak, light grey concrete (recolored to a stone block)
// and pink wool (stays full), smoothed with shapeModel on the 'all' palette.
function shapedStatue() {
  const w = 60, h = 40, mask = new Uint8Array(w * h), blocks = new Int16Array(w * h).fill(-1);
  const pick = ['stone', 'oak_planks', 'light_gray_concrete', 'pink_wool'].map(id => BLOCKS.find(b => b.id === id).i);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const p = v * w + u, body = (u - 30) ** 2 / 676 + (v - 24) ** 2 / 225 < 1, ear = v < 12 && (Math.abs(u - 14 - v / 3) < 3 || Math.abs(u - 46 + v / 3) < 3);
    if (body || ear) { mask[p] = 1; blocks[p] = pick[(u >> 3) % 4]; }
  }
  const m = voxelizeStatue({ blocks, dark: blocks, depth: null, mask, shape: inflate(mask, w, h), w, h, scale: 1, solid: false });
  return shapeModel(m, { palette: 'all', version: T || '1.20.1' });
}
// w5b-infra: a build made the app's way for the picked game: a hue sweep matched to the 'colors' preset narrowed to
// TARGET (paletteFor, as the worker does), statue body, smoothed for TARGET. On Java 26 it gets concrete/wool slabs.
function picked(relief = false, preset = 'colors', t = T || 'java-26') { // w17: no TARGET = the 26.3 upgrade path
  const w = 56, h = 40, rgba = new Uint8ClampedArray(w * h * 4), mask = new Uint8Array(w * h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const p = v * w + u, a = 2 * Math.PI * u / w, l = 0.35 + 0.5 * v / h;
    [Math.cos(a), Math.cos(a - 2.1), Math.cos(a + 2.1)].forEach((c, k) => { rgba[p * 4 + k] = 255 * Math.min(1, Math.max(0, l + 0.45 * c)); });
    rgba[p * 4 + 3] = 255; mask[p] = (u - 28) ** 2 / 729 + (v - 22) ** 2 / 324 < 1 ? 1 : 0;
  }
  const pal = paletteFor(preset, t), blocks = matchBlocks(rgba, mask, w, h, pal, 0);
  const m = relief // relief: the default first screen; depth = a dome over the mask
    ? voxelize({ blocks, depth: Float32Array.from(mask, (k, p) => k ? 1 - Math.hypot((p % w - 28) / 28, ((p / w | 0) - 22) / 18) : 0), alpha: mask.map(k => k * 255), w, h, maxDepth: 8, cutoff: 0, solid: false })
    : voxelizeStatue({ blocks, dark: blocks, depth: null, mask, shape: inflate(mask, w, h), w, h, scale: 1, solid: false });
  return shapeModel(m, { palette: pal, version: t });
}
// a 1-high, 1-deep row of the given blocks, x = position in the list
function row(ids) {
  const grid = Int16Array.from(ids), counts = new Map();
  for (const b of grid) counts.set(b, (counts.get(b) || 0) + 1);
  return { sx: grid.length, sy: 1, sz: 1, grid, total: grid.length, counts };
}
// optional real photo: BS_PHOTO=<raw rgba file>:<w>:<h> (e.g. from ffmpeg -f rawvideo -pix_fmt rgba), 'all' palette,
// flat-ish depth from brightness so the build has some relief
if (process.env.BS_PHOTO) {
  const [f, w, h] = process.env.BS_PHOTO.split(':'), W = +w, H = +h, rgba = new Uint8ClampedArray(readFileSync(f));
  const keep = new Uint8Array(W * H).fill(1), depth = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) depth[p] = (rgba[p * 4] + rgba[p * 4 + 1] + rgba[p * 4 + 2]) / 765;
  const blocks = matchBlocks(rgba, keep, W, H, 'all', 1);
  cases.photo = [voxelize({ blocks, depth, w: W, h: H, maxDepth: 3, cutoff: 0, solid: false }), { name: 'photo' }];
}

mkdirSync(out, { recursive: true });
const summary = {};
for (const [key, [m, opts]] of Object.entries(cases)) {
  const saved = { bedrock: quartz.bedrock, states: quartz.states };
  if (key === 'states') { quartz.bedrock = 'minecraft:deepslate'; quartz.states = { java: { axis: 'x' }, bedrock: { pillar_axis: 'x', test_bool: true, test_int: 3 } }; }
  const vox = [];
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    const i = (y * m.sz + z) * m.sx + x, s = m.shape ? m.shape[i] : 0;
    if (b >= 0) { const J = javaState(b, s), R = bedrockState(b, s); vox.push([x, y, z, J.name, R.name, J.props, R.states]); }
  }
  // negative control for the game tests (BS_MUTATE=1): the files get a made-up id and two swapped ids,
  // while the expected voxels above keep the real ones, so the game check must fail on exactly those
  const mut = process.env.BS_MUTATE && key === 'palette' ? ['acacia_planks', 'andesite', 'calcite'].map(id => BLOCKS.find(b => b.id === id)) : null;
  const unmut = mut?.map(b => b.bedrock);
  if (mut) { mut[0].bedrock = 'not_a_block'; [mut[1].bedrock, mut[2].bedrock] = [unmut[2], unmut[1]]; }
  // negative control for half blocks: the files get one stair turned and one slab flipped
  const flip = process.env.BS_MUTATE && key === 'halves' ? [m.shape.findIndex(v => v > 2), m.shape.indexOf(1)] : null;
  const unflip = flip?.map(i => m.shape[i]);
  if (flip) { const d = decode(unflip[0]); m.shape[flip[0]] = stairCode((d.facing + 1) & 3, d.half, d.corner); m.shape[flip[1]] = 2; }
  writeFileSync(`${out}/${key}.datapack.zip`, await exportDatapack(m, opts));
  writeFileSync(`${out}/${key}.mcpack`, await exportMcpack(m, opts));
  writeFileSync(`${out}/${key}.mcstructure`, await exportMcstructure(m, opts));
  writeFileSync(`${out}/${key}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], slug: buildSlug(m, opts.name), clearAir: !!opts.clearAir, vox }));
  Object.assign(quartz, saved);
  flip?.forEach((i, k) => { m.shape[i] = unflip[k]; });
  mut?.forEach((b, k) => { b.bedrock = unmut[k]; });
  summary[key] = [m.sx, m.sy, m.sz, m.total, datapackInfo(m, opts).command];
}
// w11-museum: five builds (odd width, even width, wider than 64, one that starts a second row, and a statue smoothed
// with slabs and stairs, so the museum's turned half blocks are checked too) on pedestals with signs, written as one museum.json in the same hall-frame form as the cases above (x right, z = front last)
{
  const M = await import('../export-museum.js');
  const items = [[model(7, 5, 5, 0.5, any), 'Café "Bob"'], [model(10, 8, 3, 0.5, any), 'Tall Tower of Doom 42'],
    [model(97, 30, 5, 0.3, any), 'Wide'], [model(90, 6, 4, 0.4, any), ''], [shapedStatue(), 'Smooth']].map(([model, title]) => ({ model, title }));
  const L = M.layoutMuseum(items.map(it => it.model)), vox = [], signs = [];
  const hall = (p, x, y, z, pz) => [p.x + x, p.y + y, L.hd - 1 - p.front - (pz - 1 - z)];
  L.place.forEach(({ lip, pedestal, build }, i) => {
    for (const p of [pedestal, build]) {
      const m = p.m;
      for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
        const k = (y * m.sz + z) * m.sx + x, b = m.grid[k], s = m.shape ? m.shape[k] : 0;
        if (b >= 0) { const J = javaState(b, s), R = bedrockState(b, s); vox.push([...hall(p, x, y, z, m.sz), J.name, R.name, J.props, R.states]); }
      }
    }
    vox.push([...hall(lip, 0, 0, 0, 1), 'minecraft:polished_andesite', 'minecraft:polished_andesite', {}, {}]);
    vox.push([...hall(lip, 0, 1, 0, 1), 'minecraft:oak_sign', 'minecraft:standing_sign', { rotation: '0' }, { ground_sign_direction: 0 }]);
    signs.push([...hall(lip, 0, 1, 0, 1), items[i].title || `Build ${i + 1}`, M.signLines(items[i].title || `Build ${i + 1}`)]);
  });
  writeFileSync(`${out}/museum.datapack.zip`, await M.exportMuseumDatapack(items));
  writeFileSync(`${out}/museum.mcpack`, await M.exportMuseumMcpack(items));
  writeFileSync(`${out}/museum.json`, JSON.stringify({ size: [L.hx, L.hy, L.hd], slug: M.museumSlug(items), clearAir: false, vox, signs,
    builds: items.map(({ title, model: m }) => {
      const v = [];
      for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
        const i = (y * m.sz + z) * m.sx + x, b = m.grid[i], s = m.shape ? m.shape[i] : 0;
        if (b >= 0) v.push([x, y, z, javaState(b, s).name, bedrockState(b, s).name]);
      }
      return { title, size: [m.sx, m.sy, m.sz], vox: v };
    }) }));
  summary.museum = [L.hx, L.hy, L.hd, vox.length, M.museumDatapackInfo(items).command];
}
console.log(JSON.stringify(summary));
