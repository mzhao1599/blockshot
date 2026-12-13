// Checks guide.js: page/section counts and that every block is accounted for, from the emitted HTML.
import { BLOCKS } from '../core.js';
import { buildGuide, pack } from '../guide.js';
import { OCC, HALF, stairCode, SLAB_BOTTOM, SLAB_TOP } from '../shapes.js';
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const make = (sx, sy, sz, fill, kinds) => {
  const grid = new Int16Array(sx * sy * sz).fill(-1), counts = new Map(); let total = 0;
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    if (rnd() > fill) continue;
    const b = Math.floor(rnd() * kinds); grid[(y * sz + z) * sx + x] = b; total++; counts.set(b, (counts.get(b) || 0) + 1);
  }
  return { sx, sy, sz, grid, total, counts };
};
let bad = 0;
const ok = (c, msg) => { if (!c) { bad++; console.error('FAIL', msg); } else console.log('ok  ', msg); };
const attr = (s, k) => +(new RegExp(`${k}="(\\d+)"`).exec(s)[1]);
function check(name, m) {
  const t0 = performance.now();
  const g = buildGuide(m, BLOCKS, { title: name });
  const ms = performance.now() - t0, h = g.html;
  const pagesInHtml = (h.match(/<div class="page/g) || []).length;
  const units = [...h.matchAll(/<section class="unit[^"]*"[^>]*>/g)].map(x => x[0]);
  const layerSum = new Map(), tileSum = new Map();
  for (const u of units) {
    const L = attr(u, 'data-layer'), n = attr(u, 'data-count');
    tileSum.set(L, (tileSum.get(L) || 0) + n); layerSum.set(L, attr(u, 'data-layer-total'));
  }
  let sumTiles = 0, layersOk = true;
  for (const [L, n] of tileSum) { sumTiles += n; if (layerSum.get(L) !== n) layersOk = false; }
  // legend entries per id from the HTML, summed over tiles
  const leg = new Map(); let legTotal = 0;
  for (const x of h.matchAll(/<li data-id="([^"]+)" data-n="(\d+)">/g)) { leg.set(x[1], (leg.get(x[1]) || 0) + +x[2]); legTotal += +x[2]; }
  const shop = new Map(); let shopTotal = 0;
  for (const x of h.matchAll(/<tr data-id="([^"]+)" data-n="(\d+)">/g)) { shop.set(x[1], (shop.get(x[1]) || 0) + +x[2]); shopTotal += +x[2]; }
  const want = new Map([...m.counts].map(([b, n]) => [BLOCKS[b].id, n]));
  const same = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
  // drawn cells: count glyphs in the SVG text rows
  let glyphs = 0; for (const x of h.matchAll(/<text x="([^"]+)" y=/g)) glyphs += x[1].split(' ').length;
  console.log(`-- ${name}: ${m.sx}x${m.sy}x${m.sz}, ${m.total} blocks, ${g.pages} pages (${g.shopPages} shopping, ${g.layerPages} layer), ${g.units} units, ${(h.length / 1e6).toFixed(1)} MB html, ${ms.toFixed(0)} ms`);
  ok(pagesInHtml === g.pages && attr(h, 'data-pages') === g.pages, 'page divs match reported pages');
  ok(new Set(units.map(u => attr(u, 'data-layer'))).size === m.sy, 'every layer has a section');
  ok(sumTiles === m.total && attr(h, 'data-total') === m.total, 'sum of layer counts = model.total');
  ok(layersOk, 'each layer header total = its tiles');
  ok(legTotal === m.total && same(leg, want), 'legend counts per block id = model.counts');
  ok(shopTotal === m.total && same(shop, want), 'shopping list per block id = model.counts');
  ok(glyphs === m.total, 'drawn cells (glyphs) = model.total');
  ok(h.includes('FRONT (south)') && h.includes('front of the build faces south'), 'front/south orientation shown');
  return { g, m };
}
const small = check('small', make(12, 6, 5, 0.6, 9));
check('big 160x120x40', make(160, 120, 40, 0.55, 40));
// packer: nothing exceeds the page box
{ const us = Array.from({ length: 200 }, (_, i) => ({ w: 40 + (i * 37) % 150, h: 10 + (i * 53) % 230 }));
  const pg = pack(us); let fit = true, n = 0;
  for (const p of pg) { let used = 0; for (const s of p.shelves) { used += s.h + (used ? 4 : 0); n += s.units.length; if (s.w > 190.001) fit = false; } if (used > 250.001) fit = false; }
  ok(fit && n === us.length, 'packer keeps every shelf inside 190 x 250 mm and loses no unit'); }
// key by id: shuffled palette + remapped grid gives identical HTML
{ const m = small.m, perm = BLOCKS.map((_, i) => i).sort(() => rnd() - 0.5);
  const B2 = perm.map(i => BLOCKS[i]), inv = new Map(perm.map((old, nw) => [old, nw]));
  const m2 = { ...m, grid: m.grid.map(b => b < 0 ? -1 : inv.get(b)) };
  ok(buildGuide(m, BLOCKS).html === buildGuide(m2, B2).html, 'palette reorder changes nothing (keyed by id)'); }
// w5c: half blocks are drawn per quarter from above (lighter = bottom half only, darker = top half only)
{ const b = HALF.findIndex(h => h), m = make(6, 2, 4, 0, 1);
  const shape = new Uint8Array(m.grid.length), codes = [SLAB_BOTTOM, SLAB_TOP, stairCode(0, 0), stairCode(1, 1), stairCode(2, 0, 3), 0];
  let want = { lo: 0, hi: 0 }; m.counts = new Map([[b, 0]]);
  codes.forEach((s, x) => { const i = x; m.grid[i] = b; shape[i] = s; m.total++; m.counts.set(b, m.counts.get(b) + 1);
    for (let q = 0; q < 4; q++) { const l = OCC[s] >> q & 1, h = OCC[s] >> (4 + q) & 1; if (l !== h) l ? want.lo++ : want.hi++; } });
  m.shape = shape;
  const h = buildGuide(m, BLOCKS).html, quarters = k => ((h.match(new RegExp(`class="${k}" d="([^"]*)"`)) || [, ''])[1].match(/h5v5h-5z/g) || []).length;
  ok(quarters('lo') === want.lo && quarters('hi') === want.hi && want.lo > 0 && want.hi > 0, `half-block quarters drawn: ${quarters('lo')}/${want.lo} bottom-only, ${quarters('hi')}/${want.hi} top-only`);
  ok(/▄/.test(h) && /▀/.test(h) && /▲N/.test(h) && /▼E/.test(h), 'legend shape tags for slabs and stairs'); }
process.exit(bad ? 1 : 0);
