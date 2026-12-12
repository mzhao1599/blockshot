// Writes the no-mod game exports for several test models plus the expected voxels (by block id) for check_game.py.
// usage: node test/make-game.mjs <outdir>
import { BLOCKS, available } from '../core.js';
// TARGET=<game version> limits random blocks to ones that exist there (default: newest, all blocks).
const POOL = BLOCKS.filter(b => !process.env.TARGET || available(b, process.env.TARGET)).map(b => b.i);
import { exportDatapack, datapackInfo } from '../export-java.js';
import { exportMcpack, exportMcstructure } from '../export-bedrock.js';
import { javaName, bedrockName, buildSlug } from '../export-common.js';
import { writeFileSync, mkdirSync } from 'fs';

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
};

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
  writeFileSync(`${out}/${key}.datapack.zip`, await exportDatapack(m, opts));
  writeFileSync(`${out}/${key}.mcpack`, await exportMcpack(m, opts));
  writeFileSync(`${out}/${key}.mcstructure`, await exportMcstructure(m, opts));
  writeFileSync(`${out}/${key}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], slug: buildSlug(m, opts.name), clearAir: !!opts.clearAir, vox }));
  Object.assign(quartz, saved);
  summary[key] = [m.sx, m.sy, m.sz, m.total, datapackInfo(m, opts).command];
}
console.log(JSON.stringify(summary));
