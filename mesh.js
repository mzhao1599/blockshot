// Pure mesher: voxel model -> typed arrays of exposed faces only. No DOM, no three.js,
// so it runs in the pipeline worker and in Node.
// Faces are emitted layer by layer (ascending y), so view3d can show "layers 1..n"
// with a draw range plus a small cap (see capFaces) instead of re-meshing.

// Minecraft-style face shade: top brightest, sides dimmer, bottom darkest.
// Face order: +x, -x, +y, -y, +z (front, south), -z.
export const SHADE = [0.72, 0.72, 1, 0.5, 0.86, 0.86];
// Corners of each face of the unit cube at the origin, counter-clockwise seen from outside.
const CORNERS = [
  [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
  [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]],
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
].flat(2);
const UV = [0, 0, 1, 0, 1, 1, 0, 1];
const FACES = Uint8Array.from({ length: 64 }, (_, b) => b.toString(2).split('1').length - 1); // bits set in a face mask

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
// Linear RGB per (block, face), shade applied in sRGB like the game does. Float32Array(blocks*6*3).
// Up faces use the block's `top` color when it has one (logs, basalt...).
export function shadeTable(blocks) {
  const t = new Float32Array(blocks.length * 18);
  for (const b of blocks) for (let f = 0; f < 6; f++) {
    const c = f === 2 && b.top ? b.top : b.rgb;
    for (let k = 0; k < 3; k++) t[(b.i * 6 + f) * 3 + k] = lin(c[k] * SHADE[f]);
  }
  return t;
}

// Writes face f of cell (x,y,z) with block b into the buffers at face slot q.
function put(o, q, x, y, z, f, b, table, ox, oz) {
  const c = (b * 6 + f) * 3, r = table[c], g = table[c + 1], bl = table[c + 2], { pos, col, uv } = o;
  x -= ox; z -= oz;
  for (let k = 0, j = f * 12, v = q * 12; k < 4; k++, j += 3, v += 3) {
    pos[v] = x + CORNERS[j]; pos[v + 1] = y + CORNERS[j + 1]; pos[v + 2] = z + CORNERS[j + 2];
    col[v] = r; col[v + 1] = g; col[v + 2] = bl;
  }
  uv.set(UV, q * 8);
}
function alloc(n) {
  const nv = n * 4, idx = nv > 65535 ? new Uint32Array(n * 6) : new Uint16Array(n * 6);
  for (let q = 0; q < n; q++) {
    const a = q * 4, i = q * 6;
    idx[i] = a; idx[i + 1] = a + 1; idx[i + 2] = a + 2; idx[i + 3] = a; idx[i + 4] = a + 2; idx[i + 5] = a + 3;
  }
  return { pos: new Float32Array(nv * 3), col: new Float32Array(nv * 3), uv: new Float32Array(nv * 2), idx };
}

// Every face of every cell whose neighbor is air (or outside the model).
// Returns { pos, col, uv, idx, layerEnd } where layerEnd[y] = index count after layer y.
export function meshModel(m, table) {
  const { sx, sy, sz, grid } = m, ox = sx / 2, oz = sz / 2, row = sx, slab = sx * sz;
  // pass 1: bit f set = face f exposed
  const mask = new Uint8Array(grid.length);
  let n = 0;
  for (let y = 0, p = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, p++) {
    if (grid[p] < 0) continue;
    let b = 0;
    if (x === sx - 1 || grid[p + 1] < 0) b |= 1;
    if (x === 0 || grid[p - 1] < 0) b |= 2;
    if (y === sy - 1 || grid[p + slab] < 0) b |= 4;
    if (y === 0 || grid[p - slab] < 0) b |= 8;
    if (z === sz - 1 || grid[p + row] < 0) b |= 16;
    if (z === 0 || grid[p - row] < 0) b |= 32;
    mask[p] = b;
    n += FACES[b];
  }
  const o = alloc(n), layerEnd = new Uint32Array(sy);
  let q = 0;
  for (let y = 0, p = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++, p++) {
      const b = mask[p];
      if (!b) continue;
      for (let f = 0; f < 6; f++) if (b & (1 << f)) put(o, q++, x, y, z, f, grid[p], table, ox, oz);
    }
    layerEnd[y] = q * 6;
  }
  o.layerEnd = layerEnd;
  return o;
}

// Top faces of layer `top` that are hidden in the full model (a block sits on them)
// but show when the view is cut at `top`. Same layout as meshModel, no layerEnd.
export function capFaces(m, top, table) {
  const { sx, sy, sz, grid } = m, ox = sx / 2, oz = sz / 2;
  if (top < 0 || top >= sy - 1) return alloc(0);
  const row = top * sz * sx, up = (top + 1) * sz * sx;
  let n = 0;
  for (let p = 0; p < sz * sx; p++) if (grid[row + p] >= 0 && grid[up + p] >= 0) n++;
  const o = alloc(n);
  let q = 0;
  for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const p = z * sx + x;
    if (grid[row + p] >= 0 && grid[up + p] >= 0) put(o, q++, x, top, z, 2, grid[row + p], table, ox, oz);
  }
  return o;
}
