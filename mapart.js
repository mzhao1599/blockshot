// Map art (pure, no DOM): a picture built for Minecraft Java's in-game map items (Java only: Bedrock map colors differ
// for 8 of the palette's 293 blocks, test/game-bedrock-map.sh, and Bedrock has no grid-snapping placement).
// A map draws each column's top block in that block's MAP color (mapcolors.js, read from the game's code),
// in one of 3 shades picked by height against the block one to the north (z-1):
// higher = HIGH, same = NORMAL, lower = LOW (MapItem.update, scale 0: (h - hNorth) + +-0.2 vs +-0.6).
// So flat art shows the NORMAL shade only; staircase art places each block up or down from its north
// neighbour to get all 3. The row just north of the map is also read (for the first row's shade), so
// every build carries one extra reference row at z = 0; the picture is z = 1 .. H.
// A map covers 128 x 128 blocks starting at x and z = -64 + 128k (MapItemSavedData.createFresh).
import { BLOCKS, PALETTES, oklab } from './core.js';
import { MAP_SHADES, BLOCK_MAP_COLOR } from './mapcolors.js';
import { structureNbt, JAVA_TILE, packMeta } from './export-java.js';
import { tiles, usedBlocks, buildSlug, modelNeeds } from './export-common.js';
import { zip } from './zip.js';

export const TILE = 128;
export const LOW = 0, NORMAL = 1, HIGH = 2; // brightness ids in the map's colors byte (color*4 + shade)

// Map colors the palette preset can make: one block per map color (survival-cheap first, then the
// flattest texture, so the block list stays short). -> [{ color, block, shades: [[r,g,b] x3] }]
export function mapColors(paletteKey) {
  const best = new Map(), ok = PALETTES[paletteKey].ok, rank = x => (x.tag === 'c' ? 0 : 1) * 10 + x.noise;
  for (const b of BLOCKS) {
    const c = BLOCK_MAP_COLOR[b.id];
    if (!c || !ok(b)) continue;
    const o = best.get(c);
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
const MAX_RUN = 40;
const cands = new Map(); // per palette + style: flat arrays of the (color, shade) choices, built once
function candidates(paletteKey, stair) {
  const key = paletteKey + (stair ? ':stair' : '');
  let C = cands.get(key);
  if (C) return C;
  const list = [];
  for (const c of mapColors(paletteKey)) for (const s of stair ? [LOW, NORMAL, HIGH] : [NORMAL]) list.push([c, s, oklab(...c.shades[s])]);
  if (!list.length) throw new Error('no map colors in this block set');
  C = { n: list.length, L: Float64Array.from(list, e => e[2][0]), A: Float64Array.from(list, e => e[2][1]), B: Float64Array.from(list, e => e[2][2]),
    color: Uint8Array.from(list, e => e[0].color), shade: Uint8Array.from(list, e => e[1]), block: Int16Array.from(list, e => e[0].block) };
  cands.set(key, C);
  return C;
}
export function quantize(rgba, w, h, paletteKey, { stair = false, dither = 0, maxRun = MAX_RUN } = {}) {
  const C = candidates(paletteKey, stair), n = w * h, lab = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) lab.set(oklab(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]), p * 3);
  const color = new Uint8Array(n), shade = new Uint8Array(n), block = new Int16Array(n), run = new Int16Array(w);
  const push = (x, y, el, ea, eb, f) => {
    if (x < 0 || x >= w || y >= h) return;
    const q = (y * w + x) * 3;
    lab[q] += el * f; lab[q + 1] += ea * f; lab[q + 2] += eb * f;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, l = lab[p * 3], a = lab[p * 3 + 1], b = lab[p * 3 + 2], r = run[x];
    let k = -1, bd = Infinity;
    for (let j = 0; j < C.n; j++) {
      const s = C.shade[j];
      if ((s === HIGH && r >= maxRun) || (s === LOW && r <= -maxRun)) continue;
      const d = (l - C.L[j]) ** 2 + (a - C.A[j]) ** 2 + (b - C.B[j]) ** 2;
      if (d < bd) { bd = d; k = j; }
    }
    const s = C.shade[k];
    color[p] = C.color[k]; shade[p] = s; block[p] = C.block[k];
    if (s === HIGH) run[x] = r > 0 ? r + 1 : 1;
    else if (s === LOW) run[x] = r < 0 ? r - 1 : -1;
    if (dither > 0) {
      const el = (l - C.L[k]) * dither, ea = (a - C.A[k]) * dither, eb = (b - C.B[k]) * dither;
      push(x + 1, y, el, ea, eb, 7 / 16); push(x - 1, y + 1, el, ea, eb, 3 / 16); push(x, y + 1, el, ea, eb, 5 / 16); push(x + 1, y + 1, el, ea, eb, 1 / 16);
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

// Map bytes -> RGBA pixels, exactly the colors the in-game map shows.
export function mapPixels(bytes) {
  const out = new Uint8ClampedArray(bytes.length * 4);
  for (let p = 0; p < bytes.length; p++) {
    const c = MAP_SHADES[bytes[p] >> 2][bytes[p] & 3];
    out[p * 4] = c >> 16 & 255; out[p * 4 + 1] = c >> 8 & 255; out[p * 4 + 2] = c & 255; out[p * 4 + 3] = 255;
  }
  return out;
}

// rgba: the picture at exactly (128*tx) x (128*ty). -> { model (lie: true), map }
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
  const map = new Uint8Array(w * h); // the bytes the game's map will hold: index x + z*w, color*4 + shade
  for (let p = 0; p < w * h; p++) map[p] = q.color[p] * 4 + q.shade[p];
  return { model: { sx, sy, sz, grid, total: sx * sz, counts, lie: true }, map };
}

// ---------- aligned placement: Java datapack ----------
// /function blockshot:<slug> snaps to the map tile the runner stands in (x, z -> -64 + 128*floor((v+64)/128),
// the same math the game uses for a new map's center), puts the picture's top-left at that corner and the
// reference row just north of it, at the runner's feet height, image top = north. No rotation, no macros
// (works on 1.20.1+). No air is written (a staircase box is mostly air): pick a flat spot with nothing above
// it; grass at feet level under a raised block is hidden by it anyway.
const O = 'bs_map';
export async function mapDatapack(m, { name = 'map art' } = {}) {
  const slug = buildSlug(m, name), ts = tiles(m.sx, m.sy, m.sz, JAVA_TILE), used = usedBlocks(m), nbts = [];
  for (const t of ts) nbts.push(await structureNbt(m, t, { used }));
  const tx = m.sx / TILE, ty = (m.sz - 1) / TILE;
  const corner = v => [`scoreboard players add #${v} ${O} 64`, `scoreboard players operation #${v} ${O} /= #128 ${O}`,
    `scoreboard players operation #${v} ${O} *= #128 ${O}`, `scoreboard players remove #${v} ${O} 64`];
  // The far side of a 2x2 build is up to 256 blocks away, past the player's loaded chunks, and /place
  // refuses unloaded spots. So: snap, forceload each map square (+ the reference row), then place once
  // every chunk reports loaded (retry each second, give up after 30 s), then drop the forceloads.
  const tag = `${O}_${slug}`, me = `@e[type=minecraft:marker,tag=${tag}]`;
  const loads = [];
  for (let j = 0; j < ty; j++) for (let i = 0; i < tx; i++) loads.push(`~${TILE * i} ~${TILE * j - 1} ~${TILE * i + TILE - 1} ~${TILE * j + TILE - 1}`);
  const chunks = [];
  for (let x = 0; x < m.sx; x += 16) for (let z = -1; z < m.sz - 1; z = z < 0 ? 0 : z + 16) chunks.push(`if loaded ~${x} ~ ~${z}`);
  const fn = n => `blockshot:${slug}/${n}`;
  const main = [
    `# Blockshot map art (${tx}x${ty} maps). Stand in the map square for its top-left (north-west) map and run: /function blockshot:${slug}`,
    `scoreboard objectives add ${O} dummy`,
    `scoreboard players set #128 ${O} 128`,
    `kill ${me}`,
    `summon minecraft:marker ~ ~ ~ {Tags:["${tag}"]}`,
    `execute as ${me} run function ${fn('snap')}`,
    `scoreboard players set #try ${O} 0`,
    `tellraw @s {"text":"Blockshot: loading the map area, the art appears in a few seconds...","color":"yellow"}`,
    `schedule function ${fn('wait')} 1s`,
    '',
  ].join('\n');
  const snap = [
    `execute store result score #x ${O} run data get entity @s Pos[0]`,
    `execute store result score #z ${O} run data get entity @s Pos[2]`,
    ...corner('x'), ...corner('z'),
    `execute store result entity @s Pos[0] double 1 run scoreboard players get #x ${O}`,
    `execute store result entity @s Pos[2] double 1 run scoreboard players get #z ${O}`,
    ...loads.map(l => `execute at @s run forceload add ${l}`), '',
  ].join('\n');
  const wait = [
    `scoreboard players add #try ${O} 1`,
    `execute as ${me} at @s ${chunks.join(' ')} run function ${fn('put')}`,
    `execute if entity ${me} if score #try ${O} matches ..30 run schedule function ${fn('wait')} 1s`,
    `execute if entity ${me} if score #try ${O} matches 31.. as ${me} run function ${fn('free')}`,
    `execute if score #try ${O} matches 31.. run tellraw @a {"text":"Blockshot: the map area did not load, nothing was placed. Try again closer to the middle.","color":"red"}`,
    '',
  ].join('\n');
  const free = [...loads.map(l => `execute at @s run forceload remove ${l}`), 'kill @s', ''].join('\n');
  const put = [
    ...ts.map((t, k) => `execute at @s run place template blockshot:${slug}/t${k} ~${t.o[0]} ~${t.o[1]} ~${t.o[2] - 1}`),
    `scoreboard players operation #x2 ${O} = #x ${O}`, `scoreboard players add #x2 ${O} ${m.sx - 1}`,
    `scoreboard players operation #z2 ${O} = #z ${O}`, `scoreboard players add #z2 ${O} ${m.sz - 2}`,
    `tellraw @a [{"text":"Blockshot map art placed: x ","color":"green"},{"score":{"name":"#x","objective":"${O}"}},{"text":" to "},{"score":{"name":"#x2","objective":"${O}"}},{"text":", z "},{"score":{"name":"#z","objective":"${O}"}},{"text":" to "},{"score":{"name":"#z2","objective":"${O}"}},{"text":". Hold an empty map inside ${tx * ty > 1 ? 'each 128x128 square' : 'it'} and use it."}]`,
    `function ${fn('free')}`, '',
  ].join('\n');
  const files = [{ name: 'pack.mcmeta', data: packMeta(`Blockshot map art ${slug} - run /function blockshot:${slug}`, modelNeeds(m).pack) }];
  for (const [dir, st] of [['functions', 'structures'], ['function', 'structure']]) {
    files.push({ name: `data/blockshot/${dir}/${slug}.mcfunction`, data: main });
    for (const [n, data] of Object.entries({ snap, wait, put, free })) files.push({ name: `data/blockshot/${dir}/${slug}/${n}.mcfunction`, data });
    nbts.forEach((b, k) => files.push({ name: `data/blockshot/${st}/${slug}/t${k}.nbt`, data: b, store: true }));
  }
  return zip(files);
}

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
      'Using the .litematic or .schem instead? Put the build\'s north-west corner at x = -64 + 128k, z = -65 + 128k (one row north of the square: that row sets the first row\'s shade).',
      'Java Edition only. Bedrock maps draw some blocks in other colors (purples, lodestone, sculk, target and stripped acacia wood, checked on a Bedrock 1.26.70 server), and only the Java datapack snaps to the map grid, so the Bedrock downloads are off in this mode.',
    ],
  };
};
