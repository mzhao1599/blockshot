// Map art (pure, no DOM): a picture built for Minecraft Java's in-game map items.
// A map draws each column's top block in that block's MAP color (mapcolors.js, read from the game's code),
// in one of 3 shades picked by height against the block one to the north (z-1):
// higher = HIGH, same = NORMAL, lower = LOW (MapItem.update, scale 0: (h - hNorth) + +-0.2 vs +-0.6).
// So flat art shows the NORMAL shade only; staircase art places each block up or down from its north
// neighbour to get all 3. The row just north of the map is also read (for the first row's shade), so
// every build carries one extra reference row at z = 0; the picture is z = 1 .. H.
// A map covers 128 x 128 blocks starting at x and z = -64 + 128k (MapItemSavedData.createFresh).
import { BLOCKS, PALETTES, oklab } from './core.js';
import { MAP_SHADES, BLOCK_MAP_COLOR } from './mapcolors.js';
import { structureNbt, JAVA_TILE } from './export-java.js';
import { tiles, usedBlocks, buildSlug } from './export-common.js';
import { zip } from './zip.js';

export const TILE = 128;
export const LOW = 0, NORMAL = 1, HIGH = 2; // brightness ids in the map's colors byte (color*4 + shade)

// Map colors the palette preset can make: one block per map color (survival-cheap first, then the
// flattest texture, so the block list stays short). -> [{ color, block, shades: [[r,g,b] x3] }]
export function mapColors(paletteKey) {
  const best = new Map();
  for (const b of BLOCKS) {
    const c = BLOCK_MAP_COLOR[b.id];
    if (!c || !PALETTES[paletteKey].ok(b)) continue;
    const o = best.get(c), rank = x => (x.tag === 'c' ? 0 : 1) * 10 + x.noise;
    if (!o || rank(b) < rank(o)) best.set(c, b);
  }
  return [...best].sort((a, b) => a[0] - b[0]).map(([color, b]) => ({
    color, block: b.i, shades: MAP_SHADES[color].map(v => [v >> 16 & 255, v >> 8 & 255, v & 255]),
  }));
}

// One (map color, shade) per pixel: Floyd-Steinberg in Oklab over the colors the map can show.
// Flat art may only use NORMAL. Staircase art caps each column's run of steps the same way (up or down,
// level steps don't break a run) at maxRun, which caps the build's height at maxRun + 1.
// -> { color: Uint8Array, shade: Uint8Array, block: Int16Array } (w*h)
export const MAX_RUN = 40;
export function quantize(rgba, w, h, paletteKey, { stair = false, dither = 0, maxRun = MAX_RUN } = {}) {
  const cand = [];
  for (const c of mapColors(paletteKey)) for (const s of stair ? [LOW, NORMAL, HIGH] : [NORMAL])
    cand.push({ color: c.color, shade: s, block: c.block, lab: oklab(...c.shades[s]) });
  if (!cand.length) throw new Error('no map colors in this block set');
  const n = w * h, lab = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) lab.set(oklab(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]), p * 3);
  const color = new Uint8Array(n), shade = new Uint8Array(n), block = new Int16Array(n), run = new Int16Array(w);
  const push = (x, y, e, f) => {
    if (x < 0 || x >= w || y >= h) return;
    const q = (y * w + x) * 3;
    lab[q] += e[0] * f; lab[q + 1] += e[1] * f; lab[q + 2] += e[2] * f;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, l = lab[p * 3], a = lab[p * 3 + 1], b = lab[p * 3 + 2];
    let best = null, bd = Infinity;
    for (const c of cand) {
      if ((c.shade === HIGH && run[x] >= maxRun) || (c.shade === LOW && run[x] <= -maxRun)) continue;
      const d = (l - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    color[p] = best.color; shade[p] = best.shade; block[p] = best.block;
    if (best.shade === HIGH) run[x] = run[x] > 0 ? run[x] + 1 : 1;
    else if (best.shade === LOW) run[x] = run[x] < 0 ? run[x] - 1 : -1;
    if (dither > 0) {
      const e = [(l - best.lab[0]) * dither, (a - best.lab[1]) * dither, (b - best.lab[2]) * dither];
      push(x + 1, y, e, 7 / 16); push(x - 1, y + 1, e, 3 / 16); push(x, y + 1, e, 5 / 16); push(x + 1, y + 1, e, 1 / 16);
    }
  }
  return { color, shade, block };
}

// Lowest heights that give each pixel its shade. Per x column, a chain from the reference row (i = 0)
// down the picture (i = 1..h): HIGH = above the previous, NORMAL = level, LOW = below.
// Level runs merge into one group; then each group sits at max(rising run ending there,
// falling run starting there), the smallest heights that keep every step's direction.
// -> Int16Array (h+1)*w, index i*w + x.
export function heights(shade, w, h) {
  const out = new Int16Array((h + 1) * w), grp = new Int32Array(h + 1), up = new Int8Array(h + 1);
  for (let x = 0; x < w; x++) {
    let g = 0;
    for (let i = 1; i <= h; i++) {
      const s = shade[(i - 1) * w + x];
      if (s !== NORMAL) { g++; up[g] = s === HIGH ? 1 : -1; }
      grp[i] = g;
    }
    const L = new Int16Array(g + 1), R = new Int16Array(g + 1);
    for (let k = 1; k <= g; k++) L[k] = up[k] > 0 ? L[k - 1] + 1 : 0;
    for (let k = g - 1; k >= 0; k--) R[k] = up[k + 1] < 0 ? R[k + 1] + 1 : 0;
    for (let i = 0; i <= h; i++) out[i * w + x] = Math.max(L[grp[i]], R[grp[i]]);
  }
  return out;
}

// The bytes the game's map will hold for this art (index x + z*w, value color*4 + shade).
export const mapBytes = q => Uint8Array.from(q.color, (c, p) => c * 4 + q.shade[p]);

// Map bytes -> RGBA pixels, exactly the colors the in-game map shows.
export function mapPixels(bytes) {
  const out = new Uint8ClampedArray(bytes.length * 4);
  bytes.forEach((v, p) => {
    const c = MAP_SHADES[v >> 2][v & 3];
    out.set([c >> 16 & 255, c >> 8 & 255, c & 255, 255], p * 4);
  });
  return out;
}

// rgba: the picture at exactly (128*tx) x (128*ty). -> { model, map, maxHeight }
// model: plain voxel model, x = map pixel column, z = 0 reference row then picture rows (north to south),
// y = height. The reference row uses the block of the pixel below it.
export function buildMapArt(rgba, w, h, { palette = 'cheap', stair = false, dither = 0, maxRun } = {}) {
  if (w % TILE || h % TILE) throw new Error(`map art must be a multiple of ${TILE} wide and tall`);
  const q = quantize(rgba, w, h, palette, { stair, dither, maxRun });
  const ht = heights(q.shade, w, h);
  let top = 0;
  for (const v of ht) if (v > top) top = v;
  const sx = w, sy = top + 1, sz = h + 1, grid = new Int16Array(sx * sy * sz).fill(-1), counts = new Map();
  for (let i = 0; i <= h; i++) for (let x = 0; x < w; x++) {
    const b = q.block[Math.max(0, i - 1) * w + x];
    grid[(ht[i * w + x] * sz + i) * sx + x] = b;
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  return { model: { sx, sy, sz, grid, total: sx * sz, counts }, map: mapBytes(q), maxHeight: top };
}

// ---------- aligned placement: Java datapack ----------
// /function blockshot:<slug> snaps to the map tile the runner stands in (x, z -> -64 + 128*floor((v+64)/128),
// the same math the game uses for a new map's center), puts the picture's top-left at that corner and the
// reference row just north of it, at the runner's feet height, image top = north. No rotation, no macros
// (works on 1.20.1+). No air is written (a staircase box is mostly air): pick a flat spot with nothing above
// it; grass at feet level under a raised block is hidden by it anyway.
const PACK_MIN = 15, PACK_MAX = 129; // same range as export-java.js (1.20.1 .. 26.4)
const O = 'bs_map';
export async function mapDatapack(m, { name = 'map art' } = {}) {
  const slug = buildSlug(m, name), ts = tiles(m.sx, m.sy, m.sz, JAVA_TILE), used = usedBlocks(m), nbts = [];
  for (const t of ts) nbts.push(await structureNbt(m, t, { used }));
  const tx = m.sx / TILE, ty = (m.sz - 1) / TILE;
  const corner = v => [`scoreboard players add #${v} ${O} 64`, `scoreboard players operation #${v} ${O} /= #128 ${O}`,
    `scoreboard players operation #${v} ${O} *= #128 ${O}`, `scoreboard players remove #${v} ${O} 64`];
  const main = [
    `# Blockshot map art (${tx}x${ty} maps). Stand in the map tile for its top-left (north-west) map and run: /function blockshot:${slug}`,
    `scoreboard objectives add ${O} dummy`,
    `scoreboard players set #128 ${O} 128`,
    `summon minecraft:marker ~ ~ ~ {Tags:["${O}"]}`,
    `execute as @e[type=minecraft:marker,tag=${O},limit=1,sort=nearest] run function blockshot:${slug}/place`,
    `scoreboard players operation #x2 ${O} = #x ${O}`, `scoreboard players add #x2 ${O} ${m.sx - 1}`,
    `scoreboard players operation #z2 ${O} = #z ${O}`, `scoreboard players add #z2 ${O} ${m.sz - 2}`,
    `tellraw @s [{"text":"Blockshot map art placed: x ","color":"green"},{"score":{"name":"#x","objective":"${O}"}},{"text":" to "},{"score":{"name":"#x2","objective":"${O}"}},{"text":", z "},{"score":{"name":"#z","objective":"${O}"}},{"text":" to "},{"score":{"name":"#z2","objective":"${O}"}},{"text":". Hold an empty map inside ${tx * ty > 1 ? 'each 128x128 square' : 'it'} and use it."}]`,
    '',
  ].join('\n');
  const place = [
    `execute store result score #x ${O} run data get entity @s Pos[0]`,
    `execute store result score #z ${O} run data get entity @s Pos[2]`,
    ...corner('x'), ...corner('z'),
    `execute store result entity @s Pos[0] double 1 run scoreboard players get #x ${O}`,
    `execute store result entity @s Pos[2] double 1 run scoreboard players get #z ${O}`,
    ...ts.map((t, k) => `execute at @s run place template blockshot:${slug}/t${k} ~${t.o[0]} ~${t.o[1]} ~${t.o[2] - 1}`),
    'kill @s', '',
  ].join('\n');
  const mcmeta = { pack: {
    description: `Blockshot map art ${slug} - run /function blockshot:${slug}`,
    pack_format: PACK_MIN, supported_formats: { min_inclusive: PACK_MIN, max_inclusive: PACK_MAX },
    min_format: PACK_MIN, max_format: PACK_MAX,
  } };
  const files = [{ name: 'pack.mcmeta', data: JSON.stringify(mcmeta, null, 2) }];
  for (const [fn, st] of [['functions', 'structures'], ['function', 'structure']]) {
    files.push({ name: `data/blockshot/${fn}/${slug}.mcfunction`, data: main });
    files.push({ name: `data/blockshot/${fn}/${slug}/place.mcfunction`, data: place });
    nbts.forEach((b, k) => files.push({ name: `data/blockshot/${st}/${slug}/t${k}.nbt`, data: b, store: true }));
  }
  return zip(files);
}

// Map tile corners near the world origin, for the "where to stand" text.
export const tileStart = v => Math.floor((v + 64) / TILE) * TILE - 64;
export const mapInfo = (m, { name = 'map art' } = {}) => {
  const slug = buildSlug(m, name), tx = m.sx / TILE, ty = (m.sz - 1) / TILE;
  return {
    file: `blockshot-${slug}-mapart.zip`,
    command: `/function blockshot:${slug}`,
    steps: [
      'Maps are drawn on a fixed grid of 128 x 128 squares. Squares start at x and z = ..., -192, -64, 64, 192, ... (press F3 to see your X and Z).',
      `Add the zip to your world's datapacks (like any Blockshot datapack), cheats on, then /reload.`,
      `Go to a flat open spot, stand inside the square you want${tx * ty > 1 ? ' for the top-left (north-west) map' : ''} and type /function blockshot:${slug}. It snaps to that square by itself.`,
      `Then hold an empty map anywhere inside ${tx * ty > 1 ? `each of the ${tx * ty} squares` : 'the square'} and use it. Stand near the middle, above the art.`,
      'Map colors are from Java Edition 26.3. Bedrock maps may show other colors.',
    ],
  };
};
