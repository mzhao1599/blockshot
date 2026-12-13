// Pure pipeline: palette, color matching, dithering, voxelizing, materials.
// No DOM here, so the Node tests can import it.

// Block list with measured colors lives in palette.js (generated from the game jar; see tools/palette).
import { BLOCKS, available } from './palette.js';
export { BLOCKS, available };
import { blockOk } from './gamever.js';
// Fingerprint of the block list. Grids carry palette indexes, so the worker's copy of palette.js (which a
// worker can't version: MODULES.md) must match the page's; the worker sends this with every build.
export const PALETTE_SIG = BLOCKS.length + ':' + BLOCKS.reduce((h, b) => [...b.id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), h), 2166136261 >>> 0);

// Blocks that change by themselves once placed (dirt turns to grass in light; Bedrock test 2026-12-13).
const UNSTABLE = new Set(['dirt']);
const PRESETS = {
  cheap: { label: 'Cheap survival blocks', ok: b => b.tag === 'c' && b.noise <= 0.1 },
  all: { label: 'Every block', ok: () => true },
  colors: { label: 'Concrete + wool only', ok: b => /_(concrete|wool)$/.test(b.id) && b.noise <= 0.1 },
};
// A plain preset key ('cheap') only offers blocks that exist in Java 1.20.1 (see available()).
const narrow = (k, t = '1.20.1') => ({ label: PRESETS[k].label, ok: b => PRESETS[k].ok(b) && blockOk(t, b) && !UNSTABLE.has(b.id) });
// w15-bedrock-modes: a '<preset>@<target>' key resolves on first read, in any copy of this module. In dev the worker
// loads core.js?v=... while modes.js, mapart.js and shapes.js import plain ./core.js (a second copy), so a key that
// paletteFor registered in one copy must still work in the other. (tools/release.mjs resolves every import inside
// r/<VERSION>/, so a release has one copy.)
const resolve = (o, k) => { const [p, t] = k.split('@'); return PRESETS[p] && !t.includes(':') ? (o[k] = narrow(p, t)) : undefined; };
export const PALETTES = new Proxy(Object.fromEntries(Object.keys(PRESETS).map(k => [k, narrow(k)])), {
  get: (o, k) => o[k] ?? (typeof k === 'string' && k.includes('@') ? resolve(o, k) : undefined),
});
// w5b-infra: the preset for a game target (gamever.js), registered once as '<preset>@<target>'; every cache keyed
// by palette key (matcher, map colors, shapes) then keys by target too. No target: the plain key.
export function paletteFor(preset, t) {
  if (!t || !PRESETS[preset]) return preset;
  const key = preset + '@' + t;
  PALETTES[key]; // registers it (see resolve)
  return key;
}

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const oklab = (r, g, b) => oklabLinear(lin(r), lin(g), lin(b));
// Oklab of a linear-light color (one copy of the matrices, shared with the per-pixel path).
function oklabLinear(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
for (const b of BLOCKS) b.lab = oklab(...b.rgb);

// w5b-infra: a very dark photo (night, a room without flash) matched to almost all black blocks. Brighten it before
// matching with one gain for all three channels (keeps the hue), measured inside the mask (alpha >= 128, or the
// rgba alpha). Only when the median is under 25% and the 99th percentile under 45% luminance; every other photo is
// left byte for byte as it was. In place; returns the gain (1 = untouched).
export function autoLevels(rgba, alpha) {
  const hist = new Uint32Array(256), N = rgba.length >> 2;
  let n = 0;
  for (let p = 0; p < N; p++) {
    if ((alpha ? alpha[p] : rgba[p * 4 + 3]) < 128) continue;
    hist[(54 * rgba[p * 4] + 183 * rgba[p * 4 + 1] + 19 * rgba[p * 4 + 2]) >> 8]++; n++;
  }
  const pct = q => { for (let i = 0, c = 0; i < 256; i++) if ((c += hist[i]) >= q * n) return i; return 255; };
  if (!n || pct(0.5) >= 64 || pct(0.99) >= 115) return 1;
  const g = Math.min(4, 217 / Math.max(1, pct(0.99))), lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.min(255, Math.round(i * g));
  for (let i = 0; i < rgba.length; i++) if ((i & 3) !== 3) rgba[i] = lut[rgba[i]];
  return g;
}

// ---------- color matching ----------
// Distance = Oklab squared distance + (noise * 0.4)^2: busy patterns read worse than their mean color.
// A lazily filled 32^3 grid over Oklab keeps, per cell, only the blocks that can be nearest somewhere
// in that cell (1-Lipschitz bound), so each lookup scans a handful of blocks and stays exact.
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = lin(i);
const G = 32, LO = [0, -0.24, -0.32], HI = [1, 0.28, 0.21]; // covers every sRGB color
const STEP = LO.map((l, k) => (HI[k] - l) / G);
const HALF_DIAG = Math.hypot(...STEP) / 2;
const matchers = new Map();
export function matcher(paletteKey) {
  let M = matchers.get(paletteKey);
  if (M) return M;
  const set = BLOCKS.filter(PALETTES[paletteKey].ok), n = set.length;
  const SL = new Float32Array(n), SA = new Float32Array(n), SB = new Float32Array(n), SP = new Float32Array(n), SI = new Int16Array(n);
  set.forEach((b, k) => { SL[k] = b.lab[0]; SA[k] = b.lab[1]; SB[k] = b.lab[2]; SP[k] = (b.noise * 0.4) ** 2; SI[k] = b.i; });
  const cells = new Array(G * G * G);
  const scan = (l, a, b, list) => { // index into set of the nearest block, over list (or all)
    let best = 0, bd = Infinity;
    const m = list ? list.length : n;
    for (let j = 0; j < m; j++) {
      const k = list ? list[j] : j;
      const dl = l - SL[k], da = a - SA[k], db = b - SB[k];
      const d = dl * dl + da * da + db * db + SP[k];
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  };
  const fill = (c, i0, i1, i2) => {
    const l = LO[0] + (i0 + 0.5) * STEP[0], a = LO[1] + (i1 + 0.5) * STEP[1], b = LO[2] + (i2 + 0.5) * STEP[2];
    const f = new Float32Array(n);
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const dl = l - SL[k], da = a - SA[k], db = b - SB[k];
      f[k] = Math.sqrt(dl * dl + da * da + db * db + SP[k]);
      if (f[k] < best) best = f[k];
    }
    const lim = best + 2 * HALF_DIAG, list = [];
    for (let k = 0; k < n; k++) if (f[k] <= lim) list.push(k);
    return (cells[c] = Int16Array.from(list));
  };
  // index into the palette set of the nearest block to an Oklab color (exact)
  const nearest = (l, a, b) => {
    const i0 = Math.floor((l - LO[0]) / STEP[0]), i1 = Math.floor((a - LO[1]) / STEP[1]), i2 = Math.floor((b - LO[2]) / STEP[2]);
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= G || i1 >= G || i2 >= G) return scan(l, a, b, null); // dithered out of gamut
    const c = (i0 * G + i1) * G + i2;
    return scan(l, a, b, cells[c] || fill(c, i0, i1, i2));
  };
  M = { nearest, SL, SA, SB, SI };
  matchers.set(paletteKey, M);
  return M;
}

// Oklab of every pixel into a Float32Array w*h*3 (L scaled by `k`, for darker side/back colors).
function labPixels(rgba, n, k = 1) {
  const lab = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) {
    const c = oklabLinear(LIN[rgba[p * 4]], LIN[rgba[p * 4 + 1]], LIN[rgba[p * 4 + 2]]);
    lab[p * 3] = c[0] * k; lab[p * 3 + 1] = c[1]; lab[p * 3 + 2] = c[2];
  }
  return lab;
}

// Pick one block per kept pixel. Floyd–Steinberg in Oklab, only across kept pixels.
// rgba: Uint8ClampedArray w*h*4; keep: Uint8Array w*h. Returns Int16Array of block index (-1 = none).
// lightness < 1 matches a darker version of each pixel (side and back faces of a statue), never dithered.
export function matchBlocks(rgba, keep, w, h, paletteKey, dither, lightness = 1) {
  const M = matcher(paletteKey), { SL, SA, SB, SI } = M;
  const lab = labPixels(rgba, w * h, lightness);
  const out = new Int16Array(w * h).fill(-1);
  if (lightness !== 1) dither = 0;
  const push = (x, y, el, ea, eb, f) => {
    if (x < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (!keep[p]) return;
    lab[p * 3] += el * f; lab[p * 3 + 1] += ea * f; lab[p * 3 + 2] += eb * f;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!keep[p]) continue;
    const l = lab[p * 3], a = lab[p * 3 + 1], b = lab[p * 3 + 2];
    const k = M.nearest(l, a, b);
    out[p] = SI[k];
    if (dither > 0) {
      const el = (l - SL[k]) * dither, ea = (a - SA[k]) * dither, eb = (b - SB[k]) * dither;
      push(x + 1, y, el, ea, eb, 7 / 16); push(x - 1, y + 1, el, ea, eb, 3 / 16);
      push(x, y + 1, el, ea, eb, 5 / 16); push(x + 1, y + 1, el, ea, eb, 1 / 16);
    }
  }
  return out;
}

// depth: Float32Array w*h, 1 = nearest, 0 = farthest (already normalized).
// Builds an upright relief facing +Z (south): stand south of it, looking north, and it reads like the photo.
// Image column u -> x = u. Image row v -> y = h-1-v (up). Depth -> z, nearer = larger z.
export function voxelize({ blocks, depth, alpha, w, h, maxDepth, cutoff, solid }) {
  const D = Math.max(0, Math.round(maxDepth));
  const ht = new Int16Array(w * h); // column thickness in blocks, 0 = removed
  for (let p = 0; p < w * h; p++) {
    if (blocks[p] < 0 || (alpha && alpha[p] < 128) || depth[p] < cutoff) continue;
    const t = cutoff >= 1 ? 1 : (depth[p] - cutoff) / (1 - cutoff);
    ht[p] = 1 + Math.round(Math.min(1, Math.max(0, t)) * D);
  }
  const sx = w, sy = h, sz = D + 1;
  const grid = new Int16Array(sx * sy * sz).fill(-1); // index = (y*sz + z)*sx + x
  const counts = new Map();
  let total = 0;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const p = v * w + u, t = ht[p];
    if (!t) continue;
    let lo = 0;
    if (!solid) {
      // only fill down to the lowest neighbor so the sides stay closed
      let m = t;
      for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const uu = u + du, vv = v + dv;
        const n = uu < 0 || vv < 0 || uu >= w || vv >= h ? 0 : ht[vv * w + uu];
        if (n < m) m = n;
      }
      lo = Math.max(0, Math.min(t - 1, m));
    }
    const x = u, y = h - 1 - v, b = blocks[p];
    for (let z = lo; z < t; z++) {
      grid[(y * sz + z) * sx + x] = b;
      total++;
    }
    counts.set(b, (counts.get(b) || 0) + (t - lo));
  }
  return { sx, sy, sz, grid, total, counts };
}

export const at = (m, x, y, z) => m.grid[(y * m.sz + z) * m.sx + x];

// "12 stacks + 5" style
export function stacks(n) {
  const s = Math.floor(n / 64), r = n % 64;
  return s ? (r ? `${s} st + ${r}` : `${s} st`) : `${r}`;
}

// Normalize raw depth (bigger = nearer) to 0..1 with 2nd/98th percentile clipping.
// With a mask, the percentiles come from the kept pixels only, so a subject gets the full range.
export function normalizeDepth(d, mask) {
  let vals = d;
  if (mask) { const v = []; for (let p = 0; p < d.length; p++) if (mask[p]) v.push(d[p]); if (v.length >= 16) vals = v; }
  const s = Float32Array.from(vals).sort();
  const lo = s[Math.floor(s.length * 0.02)], hi = s[Math.floor(s.length * 0.98)];
  const r = hi - lo || 1;
  return d.map(v => Math.min(1, Math.max(0, (v - lo) / r)));
}

// Box-average resample a single-channel w0*h0 array to w*h.
export function resample(src, w0, h0, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * h0 / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h0 / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * w0 / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w0 / w));
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += src[yy * w0 + xx]; n++; }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

// ---------- likeness: mask cleanup, depth smoothing, statue, islands ----------

// Connected components of `on` (4-neighbor) in a w*h grid. Returns { label: Int32Array (-1 = off), sizes }.
export function components2d(on, w, h) {
  const label = new Int32Array(w * h).fill(-1), sizes = [], stack = [];
  for (let p0 = 0; p0 < w * h; p0++) {
    if (!on[p0] || label[p0] >= 0) continue;
    const id = sizes.length;
    let n = 0;
    label[p0] = id; stack.push(p0);
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      n++;
      if (x > 0 && on[p - 1] && label[p - 1] < 0) { label[p - 1] = id; stack.push(p - 1); }
      if (x < w - 1 && on[p + 1] && label[p + 1] < 0) { label[p + 1] = id; stack.push(p + 1); }
      if (p >= w && on[p - w] && label[p - w] < 0) { label[p - w] = id; stack.push(p - w); }
      if (p < w * (h - 1) && on[p + w] && label[p + w] < 0) { label[p + w] = id; stack.push(p + w); }
    }
    sizes.push(n);
  }
  return { label, sizes };
}

// Subject mask cleanup, in place: drop specks (parts under 1% of the subject, min 3 px) and
// fill small holes (under 0.5% of the subject, not touching the border). Thin parts are kept:
// there is no erosion or opening.
export function cleanMask(keep, w, h) {
  let total = 0;
  for (let p = 0; p < w * h; p++) total += keep[p] ? 1 : 0;
  if (!total) return;
  const fg = components2d(keep, w, h), big = Math.max(...fg.sizes);
  const minPart = Math.max(3, total * 0.01);
  for (let p = 0; p < w * h; p++) if (keep[p] && fg.sizes[fg.label[p]] < minPart && fg.sizes[fg.label[p]] < big) keep[p] = 0;
  const holes = components2d(keep.map(v => v ? 0 : 1), w, h);
  const edge = new Uint8Array(holes.sizes.length);
  for (let x = 0; x < w; x++) { edge[holes.label[x]] = 1; edge[holes.label[(h - 1) * w + x]] = 1; }
  for (let y = 0; y < h; y++) { edge[holes.label[y * w]] = 1; edge[holes.label[y * w + w - 1]] = 1; }
  for (let p = 0; p < w * h; p++) {
    const l = holes.label[p];
    if (l >= 0 && !edge[l] && holes.sizes[l] < Math.max(2, total * 0.005)) keep[p] = 1;
  }
}

// Edge-aware depth smoothing inside the mask: 3x3 median, then a 5x5 joint bilateral filter
// guided by color and depth, so flat areas lose model noise but edges (ear vs head) stay sharp.
// Only kept pixels are read or written, so the background never bleeds into the subject.
export function smoothDepth(depth, rgba, keep, w, h) {
  const med = Float32Array.from(depth), win = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!keep[p]) continue;
    win.length = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && keep[yy * w + xx]) win.push(depth[yy * w + xx]);
    }
    win.sort((a, b) => a - b);
    med[p] = win[win.length >> 1];
  }
  const out = Float32Array.from(med);
  const sC = 2 * 28 * 28, sD = 2 * 0.08 * 0.08, sS = 2 * 1.5 * 1.5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!keep[p]) continue;
    let sw = 0, sv = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const q = yy * w + xx;
      if (!keep[q]) continue;
      const dr = rgba[p * 4] - rgba[q * 4], dg = rgba[p * 4 + 1] - rgba[q * 4 + 1], db = rgba[p * 4 + 2] - rgba[q * 4 + 2];
      const dd = med[p] - med[q];
      const wt = Math.exp(-(dx * dx + dy * dy) / sS - (dr * dr + dg * dg + db * db) / sC - dd * dd / sD);
      sw += wt; sv += wt * med[q];
    }
    out[p] = sv / sw;
  }
  return out;
}

// 1D squared distance transform (Felzenszwalb & Huttenlocher).
function edt1(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    while ((s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])) <= z[k]) k--;
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
}
// Euclidean distance from each kept pixel to the nearest removed pixel. The image border is not
// an edge: a subject cut off by the photo frame (a dog's chest) stays thick there.
export function distanceToEdge(keep, w, h) {
  const BIG = 1e12, n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n);
  const v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(w * h);
  for (let p = 0; p < w * h; p++) g[p] = keep[p] ? BIG : 0;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(Math.min(d[x], BIG));
  }
  for (let p = 0; p < w * h; p++) if (out[p] > n) out[p] = n; // no edge at all: as thick as the frame
  return out;
}

// Half-thickness of a rounded body with this silhouette: each part is treated as a tube whose radius
// is its local half-width (largest inscribed circle covering the pixel), so legs and ears stay thin
// and round while the torso or head gets thick. Returns { half: Float32Array, rmax }.
export function inflate(keep, w, h) {
  const dt = distanceToEdge(keep, w, h), R = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, r = dt[p];
    if (!r) continue;
    let ridge = true; // paint discs only from ridge points (no neighbor clearly deeper)
    for (let dy = -1; dy <= 1 && ridge; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && dt[yy * w + xx] > r + 0.75) { ridge = false; break; }
    }
    if (!ridge) continue;
    const ri = Math.ceil(r);
    for (let yy = Math.max(0, y - ri); yy <= Math.min(h - 1, y + ri); yy++) for (let xx = Math.max(0, x - ri); xx <= Math.min(w - 1, x + ri); xx++) {
      const q = yy * w + xx;
      if (keep[q] && R[q] < r && (xx - x) ** 2 + (yy - y) ** 2 <= r * r) R[q] = r;
    }
  }
  const half = new Float32Array(w * h);
  let rmax = 0;
  for (let p = 0; p < w * h; p++) {
    if (!keep[p]) continue;
    const r = Math.max(R[p], dt[p]) - 0.5, t = Math.min(dt[p] - 0.5, r);
    half[p] = Math.sqrt(Math.max(0.25, t * (2 * r - t)));
    if (r > rmax) rmax = r;
  }
  return { half, rmax: Math.max(1, rmax) };
}

// Free-standing statue ("inflate"): every kept column gets depth on both sides of a center plane, so the subject
// stands alone and reads from the front and from the side (not meant for straight behind).
// Thickness grows like sqrt(distance to the silhouette edge) (a rotund profile, capped by each part's
// own half-width), mirrored front and back; the depth model's relief goes on the front only.
// blocks: front color per pixel (may be dithered; used on the outermost voxel only); flat: the same
// without dither, for the rest of the front half (else dither speckle runs along z as streaks);
// dark: darker undithered match for side/back voxels (behind the center plane).
// depth: 0..1 within the mask (smoothed), or null. scale: thickness multiplier (1 = natural).
export function voxelizeStatue({ blocks, flat, dark, depth, mask: keep, shape, w, h, scale = 1, solid }) {
  const { half, rmax } = shape; // from inflate(mask)
  const F = new Int16Array(w * h), B = new Int16Array(w * h);
  let maxF = 0, maxB = 0;
  for (let p = 0; p < w * h; p++) {
    if (!keep[p] || blocks[p] < 0) { F[p] = B[p] = -1; continue; }
    const relief = depth ? depth[p] * 0.35 * rmax : 0;
    F[p] = Math.round(scale * (0.6 * half[p] + relief));
    B[p] = Math.round(scale * 0.6 * half[p]);
    if (F[p] > maxF) maxF = F[p];
    if (B[p] > maxB) maxB = B[p];
  }
  const c = maxB, sx = w, sy = h, sz = maxB + maxF + 1;
  const grid = new Int16Array(sx * sy * sz).fill(-1), counts = new Map();
  let total = 0;
  const put = (x, y, z, b) => { grid[(y * sz + z) * sx + x] = b; counts.set(b, (counts.get(b) || 0) + 1); total++; };
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const p = v * w + u;
    if (F[p] < 0) continue;
    const top = c + F[p], bot = c - B[p], x = u, y = h - 1 - v;
    let lo = top, hi = bot; // hollow: front shell down to the lowest neighbor front, back shell up to the highest neighbor back
    if (solid) { lo = bot; hi = top; } else {
      for (const [du, dv] of N4) {
        const uu = u + du, vv = v + dv;
        const q = vv * w + uu, inside = uu >= 0 && vv >= 0 && uu < w && vv < h && F[q] >= 0;
        lo = Math.min(lo, inside ? c + F[q] : bot);
        hi = Math.max(hi, inside ? c - B[q] : top);
      }
      lo = Math.max(bot, lo); hi = Math.min(top, hi);
    }
    for (let z = bot; z <= top; z++) {
      if (z > hi && z < lo) continue;
      put(x, y, z, z === top || dark[p] < 0 ? blocks[p] : z >= c ? (flat || blocks)[p] : dark[p]);
    }
  }
  return { sx, sy, sz, grid, total, counts };
}

const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Remove floating islands: 3D components (blocks sharing a face or an edge, so relief steps where a
// column starts one block above its neighbor stay joined); keep the biggest and any part at least
// `minKeep` blocks and 5% of the biggest. Rebuilds counts and total. In place; returns the model.
export function removeIslands(m, minKeep = 12) {
  const { sx, sy, sz, grid } = m, n = grid.length, label = new Int32Array(n).fill(-1), sizes = [];
  const stack = new Int32Array(n);
  const SL = sx * sz;
  for (let i0 = 0; i0 < n; i0++) {
    if (grid[i0] < 0 || label[i0] >= 0) continue;
    const id = sizes.length;
    let top = 0, cnt = 0;
    label[i0] = id; stack[top++] = i0;
    while (top) {
      const i = stack[--top];
      cnt++;
      const x = i % sx, z = ((i / sx) | 0) % sz, y = (i / SL) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const k = (dx !== 0) + (dy !== 0) + (dz !== 0);
        if (k === 0 || k === 3) continue; // faces and edges, not corners
        const X = x + dx, Y = y + dy, Z = z + dz;
        if (X < 0 || Y < 0 || Z < 0 || X >= sx || Y >= sy || Z >= sz) continue;
        const j = i + dx + dz * sx + dy * SL;
        if (grid[j] >= 0 && label[j] < 0) { label[j] = id; stack[top++] = j; }
      }
    }
    sizes.push(cnt);
  }
  if (sizes.length <= 1) return m;
  const big = Math.max(...sizes), keepIt = sizes.map(s => s === big || (s >= minKeep && s >= big * 0.05));
  m.counts = new Map(); m.total = 0;
  for (let i = 0; i < n; i++) {
    const b = grid[i];
    if (b < 0) continue;
    if (!keepIt[label[i]]) { grid[i] = -1; continue; }
    m.counts.set(b, (m.counts.get(b) || 0) + 1); m.total++;
  }
  return m;
}
