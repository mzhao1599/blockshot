// Pure pipeline: palette, color matching, dithering, voxelizing, materials.
// No DOM here, so the Node tests can import it.

// Approximate average colors of each block's texture (Java Edition).
// Only full, solid blocks that don't fall and have no block entity.
// tag: c = cheap in survival, r = rare/expensive
export const BLOCKS = [
  // concrete
  ['white_concrete', 207, 213, 214, 'c'], ['orange_concrete', 224, 97, 1, 'c'], ['magenta_concrete', 169, 48, 159, 'c'],
  ['light_blue_concrete', 36, 137, 199, 'c'], ['yellow_concrete', 241, 175, 21, 'c'], ['lime_concrete', 94, 169, 24, 'c'],
  ['pink_concrete', 214, 101, 143, 'c'], ['gray_concrete', 55, 58, 62, 'c'], ['light_gray_concrete', 125, 125, 115, 'c'],
  ['cyan_concrete', 21, 119, 136, 'c'], ['purple_concrete', 100, 32, 156, 'c'], ['blue_concrete', 45, 47, 143, 'c'],
  ['brown_concrete', 96, 60, 32, 'c'], ['green_concrete', 73, 91, 36, 'c'], ['red_concrete', 142, 33, 33, 'c'],
  ['black_concrete', 8, 10, 15, 'c'],
  // wool
  ['white_wool', 234, 236, 237, 'c'], ['orange_wool', 241, 118, 20, 'c'], ['magenta_wool', 190, 69, 180, 'c'],
  ['light_blue_wool', 58, 175, 217, 'c'], ['yellow_wool', 249, 198, 40, 'c'], ['lime_wool', 112, 185, 26, 'c'],
  ['pink_wool', 238, 141, 172, 'c'], ['gray_wool', 63, 68, 72, 'c'], ['light_gray_wool', 142, 142, 135, 'c'],
  ['cyan_wool', 21, 138, 145, 'c'], ['purple_wool', 122, 42, 173, 'c'], ['blue_wool', 53, 57, 157, 'c'],
  ['brown_wool', 114, 72, 41, 'c'], ['green_wool', 85, 110, 28, 'c'], ['red_wool', 161, 39, 35, 'c'],
  ['black_wool', 21, 21, 26, 'c'],
  // terracotta
  ['terracotta', 152, 94, 68, 'c'], ['white_terracotta', 210, 178, 161, 'c'], ['orange_terracotta', 162, 84, 38, 'c'],
  ['magenta_terracotta', 150, 88, 109, 'c'], ['light_blue_terracotta', 113, 109, 138, 'c'], ['yellow_terracotta', 186, 133, 35, 'c'],
  ['lime_terracotta', 104, 118, 53, 'c'], ['pink_terracotta', 162, 78, 79, 'c'], ['gray_terracotta', 58, 42, 36, 'c'],
  ['light_gray_terracotta', 135, 107, 98, 'c'], ['cyan_terracotta', 87, 91, 91, 'c'], ['purple_terracotta', 118, 70, 86, 'c'],
  ['blue_terracotta', 74, 60, 91, 'c'], ['brown_terracotta', 77, 51, 36, 'c'], ['green_terracotta', 76, 83, 42, 'c'],
  ['red_terracotta', 143, 61, 47, 'c'], ['black_terracotta', 37, 23, 16, 'c'],
  // stone, wood, misc
  ['stone', 126, 126, 126, 'c'], ['smooth_stone', 159, 159, 159, 'c'], ['cobblestone', 128, 127, 128, 'c'],
  ['andesite', 136, 136, 137, 'c'], ['diorite', 189, 188, 189, 'c'], ['granite', 149, 103, 86, 'c'],
  ['deepslate', 80, 80, 82, 'c'], ['polished_blackstone', 53, 49, 57, 'c'], ['oak_planks', 162, 131, 79, 'c'],
  ['spruce_planks', 115, 85, 49, 'c'], ['birch_planks', 192, 175, 121, 'c'], ['dark_oak_planks', 67, 43, 20, 'c'],
  ['jungle_planks', 160, 115, 81, 'c'], ['acacia_planks', 168, 90, 50, 'c'], ['cherry_planks', 226, 178, 172, 'c'],
  ['sandstone', 216, 203, 155, 'c'], ['red_sandstone', 186, 99, 29, 'c'], ['bricks', 151, 98, 83, 'c'],
  ['snow_block', 249, 254, 254, 'c'], ['quartz_block', 236, 230, 223, 'c'], ['clay', 160, 166, 179, 'c'],
  ['prismarine', 99, 156, 151, 'c'], ['dark_prismarine', 51, 91, 75, 'c'], ['nether_bricks', 44, 21, 26, 'c'],
  ['end_stone', 219, 222, 158, 'c'], ['moss_block', 89, 109, 45, 'c'], ['obsidian', 15, 11, 25, 'c'],
  // expensive
  ['gold_block', 246, 208, 61, 'r'], ['iron_block', 220, 220, 220, 'r'], ['lapis_block', 31, 67, 140, 'r'],
  ['emerald_block', 42, 203, 87, 'r'], ['diamond_block', 98, 237, 228, 'r'], ['redstone_block', 175, 24, 5, 'r'],
  ['coal_block', 16, 15, 15, 'r'],
].map(([id, r, g, b, tag], i) => ({ i, id, name: 'minecraft:' + id, rgb: [r, g, b], tag }));

export const PALETTES = {
  cheap: { label: 'Cheap survival blocks', ok: b => b.tag === 'c' },
  all: { label: 'Every block', ok: () => true },
  colors: { label: 'Concrete + wool only', ok: b => /_(concrete|wool)$/.test(b.id) },
};

const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export function oklab(r, g, b) {
  r = lin(r); g = lin(g); b = lin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
for (const b of BLOCKS) b.lab = oklab(...b.rgb);

function nearest(lab, set) {
  let best = set[0], bd = Infinity;
  for (const b of set) {
    const dl = lab[0] - b.lab[0], da = lab[1] - b.lab[1], db = lab[2] - b.lab[2];
    const d = dl * dl + da * da + db * db;
    if (d < bd) { bd = d; best = b; }
  }
  return best;
}

// Pick one block per kept pixel. Floyd–Steinberg in Oklab, only across kept pixels.
// rgba: Uint8ClampedArray w*h*4; keep: Uint8Array w*h. Returns Int16Array of block index (-1 = none).
export function matchBlocks(rgba, keep, w, h, paletteKey, dither) {
  const set = BLOCKS.filter(PALETTES[paletteKey].ok);
  const lab = new Float32Array(w * h * 3);
  for (let p = 0; p < w * h; p++) lab.set(oklab(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]), p * 3);
  const out = new Int16Array(w * h).fill(-1);
  const push = (x, y, e, f) => {
    if (x < 0 || x >= w || y >= h || !keep[y * w + x]) return;
    const q = (y * w + x) * 3;
    lab[q] += e[0] * f; lab[q + 1] += e[1] * f; lab[q + 2] += e[2] * f;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!keep[p]) continue;
    const c = [lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]];
    const b = nearest(c, set);
    out[p] = b.i;
    if (dither > 0) {
      const e = [(c[0] - b.lab[0]) * dither, (c[1] - b.lab[1]) * dither, (c[2] - b.lab[2]) * dither];
      push(x + 1, y, e, 7 / 16); push(x - 1, y + 1, e, 3 / 16); push(x, y + 1, e, 5 / 16); push(x + 1, y + 1, e, 1 / 16);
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
export function normalizeDepth(d) {
  const s = Float32Array.from(d).sort();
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
