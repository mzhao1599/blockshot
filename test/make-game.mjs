// Writes the no-mod game exports for several test models plus the expected voxels (by block id) for check_game.py.
// usage: node test/make-game.mjs <outdir>
import { BLOCKS, available, matchBlocks, voxelize } from '../core.js';
// TARGET=<game version> limits random blocks to ones that exist there (default: newest, all blocks).
const POOL = BLOCKS.filter(b => !process.env.TARGET || available(b, process.env.TARGET)).map(b => b.i);
import { exportDatapack, datapackInfo } from '../export-java.js';
import { exportMcpack, exportMcstructure } from '../export-bedrock.js';
import { javaName, bedrockName, buildSlug } from '../export-common.js';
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
};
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
    if (b >= 0) { const B = BLOCKS[b]; vox.push([x, y, z, javaName(B), bedrockName(B), B.states?.java ?? {}, B.states?.bedrock ?? {}]); }
  }
  // negative control for the game tests (BS_MUTATE=1): the files get a made-up id and two swapped ids,
  // while the expected voxels above keep the real ones, so the game check must fail on exactly those
  const mut = process.env.BS_MUTATE && key === 'palette' ? ['acacia_planks', 'andesite', 'calcite'].map(id => BLOCKS.find(b => b.id === id)) : null;
  const unmut = mut?.map(b => b.bedrock);
  if (mut) { mut[0].bedrock = 'not_a_block'; [mut[1].bedrock, mut[2].bedrock] = [unmut[2], unmut[1]]; }
  writeFileSync(`${out}/${key}.datapack.zip`, await exportDatapack(m, opts));
  writeFileSync(`${out}/${key}.mcpack`, await exportMcpack(m, opts));
  writeFileSync(`${out}/${key}.mcstructure`, await exportMcstructure(m, opts));
  writeFileSync(`${out}/${key}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], slug: buildSlug(m, opts.name), clearAir: !!opts.clearAir, vox }));
  Object.assign(quartz, saved);
  mut?.forEach((b, k) => { b.bedrock = unmut[k]; });
  summary[key] = [m.sx, m.sy, m.sz, m.total, datapackInfo(m, opts).command];
}
// w11-museum: four builds (odd width, even width, wider than 64, and one that starts a second row) on pedestals
// with signs, written as one museum.json in the same hall-frame form as the cases above (x right, z = front last)
{
  const M = await import('../export-museum.js');
  const items = [[model(7, 5, 5, 0.5, any), 'Café "Bob"'], [model(10, 8, 3, 0.5, any), 'Tall Tower of Doom 42'],
    [model(97, 30, 5, 0.3, any), 'Wide'], [model(90, 6, 4, 0.4, any), '']].map(([model, title]) => ({ model, title }));
  const L = M.layoutMuseum(items.map(it => it.model)), vox = [], signs = [];
  const hall = (p, x, y, z, pz) => [p.x + x, p.y + y, L.hd - 1 - p.front - (pz - 1 - z)];
  L.place.forEach(({ lip, pedestal, build }, i) => {
    for (const p of [pedestal, build]) {
      const m = p.m;
      for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
        const b = m.grid[(y * m.sz + z) * m.sx + x];
        if (b >= 0) { const B = BLOCKS[b]; vox.push([...hall(p, x, y, z, m.sz), javaName(B), bedrockName(B), B.states?.java ?? {}, B.states?.bedrock ?? {}]); }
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
        const b = m.grid[(y * m.sz + z) * m.sx + x];
        if (b >= 0) v.push([x, y, z, javaName(BLOCKS[b]), bedrockName(BLOCKS[b])]);
      }
      return { title, size: [m.sx, m.sy, m.sz], vox: v };
    }) }));
  summary.museum = [L.hx, L.hy, L.hd, vox.length, M.museumDatapackInfo(items).command];
}
console.log(JSON.stringify(summary));
