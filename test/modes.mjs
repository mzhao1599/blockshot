// Unit tests for modes.js and mapart.js. usage: node test/modes.mjs
import { BLOCKS, PALETTES } from '../core.js';
import { buildMode, layFlat } from '../modes.js';
import { heights, quantize, mapColors, buildMapArt, mapPixels, LOW, NORMAL, HIGH } from '../mapart.js';
import { BLOCK_MAP_COLOR, MAP_SHADES } from '../mapcolors.js';

let fails = 0;
const t = (name, cond) => { if (!cond) { fails++; console.log('FAIL', name); } else console.log('ok  ', name); };
let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// heights: every step keeps its direction, the lowest block of each column is 0, and the tallest column
// equals the longest same-direction run (the smallest possible).
{
  const w = 50, h = 60, shade = Uint8Array.from({ length: w * h }, () => [LOW, NORMAL, HIGH][Math.floor(rnd() * 3)]);
  const ht = heights(shade, w, h);
  let dir = true, floor = true, minimal = true;
  for (let x = 0; x < w; x++) {
    let lo = Infinity, hi = 0, run = 0, best = 0;
    for (let i = 0; i <= h; i++) {
      const v = ht[i * w + x]; lo = Math.min(lo, v); hi = Math.max(hi, v);
      if (i) {
        const d = v - ht[(i - 1) * w + x], s = shade[(i - 1) * w + x];
        if (!(s === HIGH ? d > 0 : s === LOW ? d < 0 : d === 0)) dir = false;
        if (s === HIGH) run = run > 0 ? run + 1 : 1; else if (s === LOW) run = run < 0 ? run - 1 : -1;
        best = Math.max(best, Math.abs(run));
      }
    }
    if (lo !== 0) floor = false;
    if (hi !== best) minimal = false;
  }
  t('heights keep every shade step', dir); t('heights start at 0', floor); t('heights are minimal', minimal);
}

// a test picture
const W = 128, H = 128, rgba = new Uint8ClampedArray(W * H * 4);
for (let p = 0; p < W * H; p++) rgba.set([rnd() * 255, (p % W) * 2, (p / W) * 2, 255], p * 4);

// mapColors: only blocks the preset allows, one per map color, every palette block has a map color
for (const key of Object.keys(PALETTES)) {
  const c = mapColors(key);
  t(`mapColors(${key}) only allowed blocks, unique colors`, c.every(e => PALETTES[key].ok(BLOCKS[e.block]) && BLOCK_MAP_COLOR[BLOCKS[e.block].id] === e.color) && new Set(c.map(e => e.color)).size === c.length);
}
t('every palette block has a map color', BLOCKS.every(b => BLOCK_MAP_COLOR[b.id] > 0));
t('shade table: HIGH = base, NORMAL = 220/255, LOW = 180/255', MAP_SHADES.every((s, id) => !id || [180, 220].every((k, j) => [16, 8, 0].every(sh => (s[j] >> sh & 255) === Math.floor((s[2] >> sh & 255) * k / 255)))));

// flat map art: one layer, NORMAL shade only, every column filled, reference row = row 0's block
{
  const r = buildMapArt(rgba, W, H, { palette: 'cheap', dither: 0.5 });
  const m = r.model;
  t('flat map: 128 x 1 x 129', m.sx === 128 && m.sy === 1 && m.sz === 129 && m.total === 128 * 129);
  t('flat map: NORMAL shade only', r.map.every(v => (v & 3) === NORMAL));
  t('flat map: reference row copies row 0', [...Array(W).keys()].every(x => m.grid[x] === m.grid[W + x]));
  t('flat map: blocks match their map bytes', [...Array(W * H).keys()].every(p => BLOCK_MAP_COLOR[BLOCKS[m.grid[(1 + Math.floor(p / W)) * W + p % W]].id] === r.map[p] >> 2));
  const px = mapPixels(r.map);
  t('mapPixels gives the game RGB', px[3] === 255 && (px[0] << 16 | px[1] << 8 | px[2]) === MAP_SHADES[r.map[0] >> 2][r.map[0] & 3]);
}
// staircase: uses all 3 shades, height capped by maxRun, one block per column
{
  const r = buildMapArt(rgba, W, H, { palette: 'all', dither: 1, stair: true, maxRun: 12 });
  const m = r.model, sh = new Set([...r.map].map(v => v & 3));
  t('stair map: 3 shades', sh.size === 3 && !sh.has(3));
  t('stair map: height capped (maxRun 12 -> sy <= 13)', m.sy <= 13);
  let one = true;
  for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) { let n = 0; for (let y = 0; y < m.sy; y++) n += m.grid[(y * m.sz + z) * m.sx + x] >= 0; if (n !== 1) one = false; }
  t('stair map: exactly one block per column', one);
  t('stair map: 2x1 tiles size', buildMapArt(new Uint8ClampedArray(256 * 128 * 4).fill(200), 256, 128, { stair: true }).model.sx === 256);
  let threw = false; try { buildMapArt(rgba, 100, 128); } catch { threw = true; }
  t('map art refuses non-128 sizes', threw);
}
// quantize flat never picks other shades even with full dither
t('flat quantize stays NORMAL', quantize(rgba, W, H, 'colors', { dither: 1 }).shade.every(s => s === NORMAL));

// mural + ground
{
  const w = 6, h = 4, img = new Uint8ClampedArray(w * h * 4).fill(240), keep = new Uint8Array(w * h).fill(1);
  img.set([200, 20, 20, 255], 0); keep[w * h - 1] = 0; // red top-left, hole bottom-right
  const red = b => BLOCKS[b].id.includes('red');
  const mural = buildMode('mural', { rgba: img, keep, w, h, opts: { palette: 'cheap', dither: 0 } }).model;
  t('mural: w x h x 1', mural.sx === w && mural.sy === h && mural.sz === 1 && mural.total === w * h - 1);
  t('mural: image top-left is top-left (x 0, y top)', red(mural.grid[(h - 1) * w]));
  t('mural: hole at bottom-right', mural.grid[w - 1] === -1);
  const g = buildMode('ground', { rgba: img, keep, w, h, opts: { palette: 'cheap', dither: 0 } }).model;
  t('ground: w x 1 x h', g.sx === w && g.sy === 1 && g.sz === h && g.total === w * h - 1);
  t('ground: image top-left at north-west (x 0, z 0)', red(g.grid[0]));
  t('ground: hole at south-east', g.grid[(h - 1) * w + w - 1] === -1);
  t('ground: only blocks that look the same on top', [...g.counts.keys()].every(b => !BLOCKS[b].top));
  t('layFlat keeps counts', layFlat(mural).counts === mural.counts);
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
