// Checks mesh.js: draw range for layers 1..n plus capFaces equals a fresh mesh of the cut model.
import { BLOCKS } from '../core.js';
import { meshModel, capFaces, shadeTable } from '../mesh.js';
const table = shadeTable(BLOCKS);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sx = 9, sy = 7, sz = 5, grid = new Int16Array(sx * sy * sz);
for (let i = 0; i < grid.length; i++) grid[i] = rnd() < 0.6 ? Math.floor(rnd() * BLOCKS.length) : -1;
const m = { sx, sy, sz, grid };
const faces = o => { // set of "x,y,z,r,g,b" quads (sorted corners) for comparison
  const s = [];
  for (let q = 0; q < o.idx.length / 6; q++) {
    const c = []; for (let k = 0; k < 4; k++) c.push([...o.pos.slice((q * 4 + k) * 3, (q * 4 + k) * 3 + 3)].join(','));
    s.push(c.sort().join('|') + '#' + [...o.col.slice(q * 12, q * 12 + 3)].map(v => v.toFixed(5)).join(','));
  }
  return s.sort().join('\n');
};
const full = meshModel(m, table);
let ok = true;
for (let top = 0; top < sy; top++) {
  const cut = { sx, sy: top + 1, sz, grid: grid.slice(0, (top + 1) * sz * sx) };
  const ref = meshModel(cut, table);
  // the cut model is shorter, so shift its x/z origin is the same (sx, sz unchanged); y matches
  const n = full.layerEnd[top] / 6, cap = capFaces(m, top, table);
  const got = { pos: new Float32Array([...full.pos.slice(0, n * 12), ...cap.pos]), col: new Float32Array([...full.col.slice(0, n * 12), ...cap.col]), idx: { length: (n + cap.idx.length / 6) * 6 } };
  if (faces(got) !== faces(ref)) { ok = false; console.log('layer mismatch at', top); }
}
console.log(ok ? `ok: ${full.idx.length / 3} tris, layer cuts match` : 'FAIL'); process.exit(ok ? 0 : 1);
