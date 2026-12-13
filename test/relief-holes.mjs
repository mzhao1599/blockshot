// Front-view see-through check for hollow reliefs: shaping must not open a hole (sky through the build)
// at a front-view pixel whose 8 neighbouring pixels are all part of the build. usage: node test/relief-holes.mjs
import { BLOCKS, voxelize } from '../core.js';
import { shapeModel, OCC } from '../shapes.js';
const OAK = BLOCKS.find(b => b.id === 'oak_planks').i;
export function holes(m) {
  const { sx, sy, sz, grid, shape } = m, col = new Uint8Array(sx * sy);
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) if (grid[(y * sz + z) * sx + x] >= 0) col[y * sx + x] = 1;
  let n = 0;
  for (let y = 1; y < sy - 1; y++) for (let x = 1; x < sx - 1; x++) {
    let inner = true;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!col[(y + dy) * sx + x + dx]) inner = false;
    if (!inner) continue;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      let hit = false;
      for (let z = 0; z < sz && !hit; z++) { const p = (y * sz + z) * sx + x; if (grid[p] >= 0) for (let k = 0; k < 2; k++) if (OCC[shape ? shape[p] : 0] >> (j * 4 + k * 2 + i) & 1) hit = true; }
      if (!hit) n++;
    }
  }
  return n;
}
let fails = 0;
for (const [name, f] of [['ramp', (u, v) => (u + v) / 80], ['disc', (u, v) => ((u - 20) ** 2 + (v - 20) ** 2 < 150 ? 1 : 0.2)], ['bumps', (u, v) => 0.5 + 0.5 * Math.sin(u / 3) * Math.cos(v / 4)]]) {
  const w = 40, h = 40, depth = new Float32Array(w * h), blocks = new Int16Array(w * h).fill(OAK);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) depth[v * w + u] = f(u, v);
  const m = voxelize({ blocks, depth, w, h, maxDepth: 10, cutoff: 0, solid: false });
  const before = holes(m);
  shapeModel(m, { palette: 'all' });
  const after = holes(m), shaped = m.shape.filter(s => s).length;
  console.log(`${name}: ${shaped} half blocks, see-through half-pixels before ${before} after ${after}`);
  if (after > before) fails++;
}
console.log(fails ? 'FAIL: shaping opened holes in a relief' : 'ok: no new holes'); process.exit(fails ? 1 : 0);
