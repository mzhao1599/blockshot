// Checks mesh.js: draw range for layers 1..n plus capFaces equals a fresh mesh of the cut model,
// for plain models and for models with slabs and stairs (model.shape); and that shaped meshes cover
// exactly the exposed surface of the sub-cell occupancy (no holes, no hidden faces).
import { BLOCKS } from '../core.js';
import { meshModel, capFaces, shadeTable } from '../mesh.js';
import { OCC } from '../shapes.js';
const table = shadeTable(BLOCKS);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// Faces as a sorted list of half-size unit squares "x,y,z,normal#color", so one whole face equals its 4 quarters.
const units = o => {
  const s = [];
  for (let q = 0; q < o.idx.length / 6; q++) {
    const c = [0, 1, 2, 3].map(k => [...o.pos.slice((q * 4 + k) * 3, (q * 4 + k) * 3 + 3)]);
    const lo = [0, 1, 2].map(a => Math.min(...c.map(v => v[a]))), hi = [0, 1, 2].map(a => Math.max(...c.map(v => v[a])));
    const flat = [0, 1, 2].find(a => lo[a] === hi[a]);
    const e1 = c[1].map((v, a) => v - c[0][a]), e2 = c[2].map((v, a) => v - c[0][a]);
    const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]].map(Math.sign).join('');
    const col = [...o.col.slice(q * 12, q * 12 + 3)].map(v => v.toFixed(5)).join(',');
    const ax = [0, 1, 2].filter(a => a !== flat);
    for (let u = lo[ax[0]]; u < hi[ax[0]] - 1e-6; u += 0.5) for (let v = lo[ax[1]]; v < hi[ax[1]] - 1e-6; v += 0.5) {
      const p = [0, 0, 0]; p[flat] = lo[flat]; p[ax[0]] = u; p[ax[1]] = v;
      s.push(p.join(',') + nrm + '#' + col);
    }
  }
  return s.sort().join('\n');
};
let ok = true;
function check(name, m) {
  const { sx, sy, sz, grid, shape } = m, full = meshModel(m, table);
  for (let top = 0; top < sy; top++) {
    const n3 = (top + 1) * sz * sx;
    const cut = { sx, sy: top + 1, sz, grid: grid.slice(0, n3), shape: shape && shape.slice(0, n3) };
    const ref = meshModel(cut, table);
    const n = full.layerEnd[top] / 6, cap = capFaces(m, top, table);
    const got = { pos: new Float32Array([...full.pos.slice(0, n * 12), ...cap.pos]), col: new Float32Array([...full.col.slice(0, n * 12), ...cap.col]), idx: { length: (n + cap.idx.length / 6) * 6 } };
    if (units(got) !== units(ref)) { ok = false; console.log(name, 'layer mismatch at', top); break; }
  }
  // surface check: exposed sub-cell faces from the occupancy alone
  const occ = (x, y, z) => x < 0 || y < 0 || z < 0 || x >= 2 * sx || y >= 2 * sy || z >= 2 * sz ? 0 : (() => {
    const p = ((y >> 1) * sz + (z >> 1)) * sx + (x >> 1);
    if (grid[p] < 0) return 0;
    return (OCC[shape ? shape[p] : 0] >> (((y & 1) << 2) | ((z & 1) << 1) | (x & 1))) & 1;
  })();
  let want = 0, area = 0;
  for (let y = 0; y < 2 * sy; y++) for (let z = 0; z < 2 * sz; z++) for (let x = 0; x < 2 * sx; x++) if (occ(x, y, z))
    for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (!occ(x + a, y + b, z + c)) want++;
  area = units(full).split('\n').filter(Boolean).length;
  if (area !== want) { ok = false; console.log(name, 'surface', area, 'quarter faces vs', want, 'exposed'); }
  return full;
}
for (const shaped of [false, true]) {
  const sx = 9, sy = 7, sz = 5, grid = new Int16Array(sx * sy * sz), shape = new Uint8Array(grid.length);
  for (let i = 0; i < grid.length; i++) { grid[i] = rnd() < 0.6 ? Math.floor(rnd() * BLOCKS.length) : -1; if (shaped && grid[i] >= 0 && rnd() < 0.5) shape[i] = 1 + Math.floor(rnd() * 42); }
  const full = check(shaped ? 'shaped' : 'plain', shaped ? { sx, sy, sz, grid, shape } : { sx, sy, sz, grid });
  console.log(shaped ? 'shaped' : 'plain ', `${full.idx.length / 3} tris`);
}
console.log(ok ? 'ok: layer cuts match, surface exact' : 'FAIL'); process.exit(ok ? 0 : 1);
