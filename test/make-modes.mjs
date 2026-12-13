// Writes the build-mode test exports: mural + ground (normal exporters, check_game.py json format) and
// map art (aligned datapack + the expected map bytes) for check_mapart.py and the real-game test.
// usage: node test/make-modes.mjs <outdir> [photo.rgba:w:h] ; photo = raw RGBA (any size; resampled here)
import { BLOCKS } from '../core.js';
import { buildMode } from '../modes.js';
import { mapDatapack, mapInfo } from '../mapart.js';
import { exportDatapack, datapackInfo } from '../export-java.js';
import { exportMcpack, exportMcstructure } from '../export-bedrock.js';
import { litematic, schem } from '../nbt.js';
import { javaName, bedrockName, javaProps, buildSlug } from '../export-common.js';
import { writeFileSync, mkdirSync, readFileSync } from 'fs';

const out = process.argv[2];
mkdirSync(out, { recursive: true });
// source picture: a photo if given, else a test card (asymmetric so flips and offsets show)
let src;
if (process.argv[3]) {
  const [f, w, h] = process.argv[3].split(':');
  src = { rgba: new Uint8ClampedArray(readFileSync(f)), w: +w, h: +h };
} else {
  const w = 256, h = 256, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4;
    rgba.set([x, y, (x * y) & 255, 255], p);
    if (x < 30 && y < 30) rgba.set([220, 30, 30, 255], p); // red top-left
  }
  src = { rgba, w, h };
}
// nearest-neighbour cover crop to w x h
function sample(w, h) {
  const k = Math.max(w / src.w, h / src.h), ox = (src.w * k - w) / 2, oy = (src.h * k - h) / 2, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(src.w - 1, Math.floor((x + ox) / k)), sy = Math.min(src.h - 1, Math.floor((y + oy) / k)), q = (sy * src.w + sx) * 4;
    rgba.set(src.rgba.subarray(q, q + 4), (y * w + x) * 4);
  }
  return rgba;
}
const vox = m => {
  const v = [];
  for (let y = 0; y < m.sy; y++) for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const b = m.grid[(y * m.sz + z) * m.sx + x];
    if (b >= 0) { const B = BLOCKS[b]; v.push([x, y, z, javaName(B), bedrockName(B), B.states?.java ?? {}, B.states?.bedrock ?? {}]); }
  }
  return v;
};
const summary = {};
// mural / ground: the normal exporters, relative to the player (game_cmds.py + check_game.py check them)
for (const mode of ['mural', 'ground']) {
  const w = 40, h = 30, rgba = sample(w, h), keep = new Uint8Array(w * h).fill(1);
  for (let p = 0; p < 40; p++) keep[p * 7 % (w * h)] = 0; // some holes (a cut background)
  const { model: m } = buildMode(mode, { rgba, keep, w, h, opts: { palette: 'cheap', dither: 0.6 } });
  const opts = { name: mode };
  // w15: negative control for the game tests (BS_MUTATE=1): the ground .mcpack has the picture's left and right
  // edge columns swapped (a left-right flip of the edges; a whole mirror makes thousands of failures, too slow to list)
  const swapEdges = () => { const r = rgba.slice(), k = keep.slice();
    for (let y = 0; y < h; y++) for (const [a, b] of [[0, w - 1], [w - 1, 0]]) { r.set(rgba.subarray((y * w + a) * 4, (y * w + a) * 4 + 4), (y * w + b) * 4); k[y * w + b] = keep[y * w + a]; }
    return buildMode(mode, { rgba: r, keep: k, w, h, opts: { palette: 'cheap', dither: 0.6 } }).model; };
  const mm = process.env.BS_MUTATE && mode === 'ground' ? swapEdges() : m;
  writeFileSync(`${out}/${mode}.datapack.zip`, await exportDatapack(m, opts));
  writeFileSync(`${out}/${mode}.mcpack`, await exportMcpack(mm, opts));
  writeFileSync(`${out}/${mode}.mcstructure`, await exportMcstructure(m, opts));
  writeFileSync(`${out}/${mode}.litematic`, await litematic(m));
  writeFileSync(`${out}/${mode}.schem`, await schem(m));
  writeFileSync(`${out}/${mode}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], slug: buildSlug(mm, opts.name), clearAir: false, vox: vox(m) }));
  summary[mode] = [m.sx, m.sy, m.sz, m.total, datapackInfo(m, opts).command];
}
// map art: flat 1x1, staircase 1x1, staircase 2x2
for (const [key, tx, ty, stair] of [['mapflat', 1, 1, false], ['mapstair', 1, 1, true], ['map2x2', 2, 2, true]]) {
  const w = 128 * tx, h = 128 * ty;
  const { model: m, map } = buildMode('map', { rgba: sample(w, h), w, h, opts: { palette: 'cheap', dither: 0.6, stair } });
  const opts = { name: key };
  writeFileSync(`${out}/${key}.mapart.zip`, await mapDatapack(m, opts));
  writeFileSync(`${out}/${key}.datapack.zip`, await exportDatapack(m, opts)); // the plain exporters take it too
  writeFileSync(`${out}/${key}.mcpack`, await exportMcpack(m, opts));
  writeFileSync(`${out}/${key}.litematic`, await litematic(m));
  writeFileSync(`${out}/${key}.schem`, await schem(m));
  // vox: [x, y, z, block id, java block state for `execute if block`]
  const state = b => javaName(b) + (Object.keys(javaProps(b)).length ? '[' + Object.entries(javaProps(b)).map(([k, v]) => k + '=' + v).join(',') + ']' : '');
  writeFileSync(`${out}/${key}.json`, JSON.stringify({ size: [m.sx, m.sy, m.sz], tiles: [tx, ty], slug: buildSlug(m, opts.name),
    vox: vox(m).map(v => { const B = BLOCKS.find(b => javaName(b) === v[3]); return [v[0], v[1], v[2], B.id, state(B)]; }), map: [...map] }));
  summary[key] = [m.sx, m.sy, m.sz, m.total, mapInfo(m, opts).command];
}
console.log(JSON.stringify(summary));
