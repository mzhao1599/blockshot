// Builds an asymmetric test image, voxelizes it, writes .litematic and .schem plus the expected voxels.
import { matchBlocks, voxelize, BLOCKS } from '../core.js';
import { litematic, schem } from '../nbt.js';
import { javaName, javaProps } from '../export-common.js';
import { writeFileSync } from 'fs';
const out = process.argv[2];
const w = process.argv[3] === 'rand' ? 37 : 7, h = process.argv[3] === 'rand' ? 23 : 5, rgba = new Uint8ClampedArray(w * h * 4), keep = new Uint8Array(w * h).fill(1), depth = new Float32Array(w * h);
for (let p = 0; p < w * h; p++) { rgba.set([240, 240, 240, 255], p * 4); depth[p] = 0.5; }
rgba.set([200, 20, 20, 255], 0);            // top-left pixel red
rgba.set([20, 20, 200, 255], (w * h - 1) * 4); // bottom-right blue
depth[0] = 1; depth[w * h - 1] = 0;          // red sticks out, blue is flat
keep[3] = 0;                                  // a hole top-middle
if (process.argv[3] === 'rand') { for (let p = 0; p < w * h; p++) { rgba.set([Math.random()*255, Math.random()*255, Math.random()*255, 255], p * 4); depth[p] = Math.random(); } }
const blocks = matchBlocks(rgba, keep, w, h, process.argv[3] === 'rand' ? 'all' : 'cheap', process.argv[3] === 'rand' ? 1 : 0);
const m = voxelize({ blocks, depth, w, h, maxDepth: 4, cutoff: 0, solid: false });
writeFileSync(out + '/t.litematic', await litematic(m));
writeFileSync(out + '/t.schem', await schem(m));
const vox = [];
for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
  const b = m.grid[(y * m.sz + z) * m.sx + x]; if (b >= 0) { const p = Object.entries(javaProps(BLOCKS[b])).map(([k, v]) => `${k}=${v}`).join(','); vox.push([x, y, z, javaName(BLOCKS[b]) + (p ? `[${p}]` : '')]); }
}
writeFileSync(out + '/t.json', JSON.stringify({ size: [m.sx, m.sy, m.sz], total: m.total, vox }));
console.log('size', m.sx, m.sy, m.sz, 'total', m.total, 'red block at', vox.filter(v => v[3].includes('red')).map(v => v.slice(0, 3)).join(' | '));
