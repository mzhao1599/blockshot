// Printable survival build guide. buildGuide(model, BLOCKS, opts) is pure (no DOM): it returns an HTML
// document string with its own print CSS. mountGuide() adds the button + in-page print overlay (browser only).
// Everything is keyed by block id; palette indexes are only used to read model.grid.
//
// Layout is computed in millimetres by a packer, so every unit provably fits a page box of 190 x 250 mm
// (inside both A4 and Letter with 10 mm margins). Each page is an explicit .page div with a hard break.

import { lock } from './lock.js';
import { stateLabel, itemId, OCC, decode } from './shapes.js'; // w9-halfblocks

const PAGE_W = 190, PAGE_H = 250, GAP = 4;
// Density (w5c): 2.3 mm cells (2.1 mm when that keeps a layer in one piece) with the letter at 90% of the cell
// (2.07 / 1.89 mm), no smaller than the old 2.6 mm cell at 70% (1.82 mm); legend in 34 mm columns.
const MIN_CELL = 2.3;          // mm; smallest cell
const FIT_CELL = 2.1;          // mm; smallest cell, only to keep a layer in one piece
const GLYPH = 9;               // letter size in cell units (1 cell = 10)
const LEG_COL = 34;            // mm per legend column
const AXIS_L = 6, AXIS_T = 4;  // mm reserved for coordinate labels
const HEAD = 6, FRONT = 4, PAD = 3, LEG_ROW = 3.3;
const SHOP_ROW = 5, SHOP_HEAD = 18;

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const nice = id => id.replace(/_/g, ' ');
const fmt = n => n.toLocaleString('en-US');
const r1 = n => Math.round(n * 10) / 10;

// "12 st + 5" (64 per stack)
function stacksOf(n) {
  const s = Math.floor(n / 64), r = n % 64;
  return s ? (r ? `${s} st + ${r}` : `${s} st`) : `${r}`;
}
const shulkers = n => n >= 1728 ? (n / 1728).toFixed(1) : (n / 1728).toFixed(2);

// One character per kind in a layer. Plain letters/digits first, then more single characters.
const POOL = 'ABCDEFGHJKLMNPQRSTUVWXYZ123456789abcdefghjkmnpqrstuvwxyz#%&@*+=?~^$';
const sym = i => i < POOL.length ? POOL[i] : String.fromCharCode(0x100 + i - POOL.length);

const FAMILIES = [
  ['Glazed terracotta', /glazed_terracotta$/], ['Terracotta', /terracotta$/], ['Concrete', /concrete$/],
  ['Wool', /wool$/], ['Planks', /(planks|mosaic)$/], ['Logs and wood', /(log|wood|stem|hyphae)$/],
  ['Copper', /copper/], ['Ores and metal blocks', /(ore|debris|_block)$/],
  ['Stone and bricks', /(stone|deepslate|andesite|diorite|granite|tuff|basalt|blackstone|brick|cobble|calcite|sandstone|prismarine)/],
];
const family = id => (FAMILIES.find(([, re]) => re.test(id)) || ['Other'])[0];

const lum = rgb => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

// ---------- shopping list ----------
function shopRows(totals, info) {
  const groups = new Map();
  for (const [id, n] of totals) {
    const f = family(id);
    if (!groups.has(f)) groups.set(f, { name: f, n: 0, items: [] });
    const g = groups.get(f); g.n += n; g.items.push([id, n]);
  }
  const order = [...groups.values()].sort((a, b) => (a.name === 'Other') - (b.name === 'Other') || b.n - a.n || (a.name < b.name ? -1 : 1));
  const rows = [];
  for (const g of order) {
    rows.push({ head: g.name, n: g.n });
    g.items.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    for (const [id, n] of g.items) rows.push({ id, n, rgb: info.get(id).rgb });
  }
  return rows;
}
function shopPages(rows, total) {
  const cap = Math.floor((PAGE_H - SHOP_HEAD) / SHOP_ROW) - 3; // slack for header row + totals
  const pages = [];
  let cur = [];
  for (const r of rows) {
    if (cur.length >= cap) {
      const orphan = cur.length && cur[cur.length - 1].head ? [cur.pop()] : [];
      pages.push(cur); cur = orphan;
    }
    if (r.head && cur.length >= cap - 1) { pages.push(cur); cur = []; }
    cur.push(r);
  }
  pages.push(cur);
  return pages.map((p, i) => {
    const body = p.map(r => r.head
      ? `<tr class="gh"><td colspan="5">${esc(r.head)} <small>${fmt(r.n)} blocks</small></td></tr>`
      : `<tr data-id="${esc(r.id)}" data-n="${r.n}"><td><i class="sw" style="background:rgb(${r.rgb})"></i></td><td>${esc(nice(r.id))}</td><td class="n">${fmt(r.n)}</td><td class="n">${stacksOf(r.n)}</td><td class="n">${shulkers(r.n)}</td></tr>`).join('');
    const last = i === pages.length - 1;
    return `<div class="page shop"><h2>Shopping list${pages.length > 1 ? ` <small>page ${i + 1} of ${pages.length}</small>` : ''}</h2>`
      + `<table><thead><tr><th></th><th>Block</th><th class="n">Count</th><th class="n">Stacks (64)</th><th class="n">Shulker boxes</th></tr></thead><tbody>${body}</tbody>`
      + (last ? `<tfoot><tr data-total="${total}"><td></td><td>Total</td><td class="n">${fmt(total)}</td><td class="n">${stacksOf(total)}</td><td class="n">${shulkers(total)}</td></tr></tfoot>` : '')
      + `</table></div>`;
  });
}

// ---------- layer units ----------
// Build the units (one per layer tile) in bottom-to-top order. Each: { w, h, html }.
function layerUnits(m, ids, info, shapeOf) {
  const { sx, sy, sz, grid } = m;
  const units = [], perLayer = [];
  for (let y = 0; y < sy; y++) {
    const base = y * sz * sx, cnt = new Map();
    let x0 = sx, x1 = -1, z0 = sz, z1 = -1, total = 0;
    for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
      const b = grid[base + z * sx + x];
      if (b < 0) continue;
      const id = ids[b];
      cnt.set(id, (cnt.get(id) || 0) + 1); total++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    perLayer.push({ y, total });
    const head = `Layer ${y + 1} of ${sy}`;
    if (!total) {
      units.push({ w: 60, h: 11, html: `<section class="unit empty" data-layer="${y + 1}" data-layer-total="0" data-count="0"><div class="uh"><b>${head}</b> · empty</div></section>` });
      continue;
    }
    // symbols keyed per layer, most used first
    const kinds = [...cnt].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const symOf = new Map(kinds.map(([id], i) => [id, sym(i)]));
    const W = x1 - x0 + 1, D = z1 - z0 + 1;
    const fit = Math.floor((PAGE_W - AXIS_L - 2) / W * 20) / 20; // a layer a little too wide for MIN_CELL shrinks to FIT_CELL instead of splitting
    const c = fit < MIN_CELL && fit >= FIT_CELL ? fit : r1(Math.min(5, Math.max(MIN_CELL, 100 / Math.max(W, D))));
    const maxC = Math.floor((PAGE_W - AXIS_L - 2) / c), maxR = Math.floor(175 / c);
    const nx = Math.ceil(W / maxC), nz = Math.ceil(D / maxR);
    for (let tz = 0; tz < nz; tz++) for (let tx = 0; tx < nx; tx++) {
      const a = x0 + Math.floor(tx * W / nx), b2 = x0 + Math.floor((tx + 1) * W / nx) - 1;
      const e = z0 + Math.floor(tz * D / nz), f = z0 + Math.floor((tz + 1) * D / nz) - 1;
      units.push(tile({ m, y, ids, info, shapeOf, symOf, c, x0: a, x1: b2, z0: e, z1: f, head, total, tx, tz, nx, nz }));
    }
  }
  return { units, perLayer };
}

function tile({ m, y, ids, info, shapeOf, symOf, c, x0, x1, z0, z1, head, total, tx, tz, nx, nz }) {
  const { sx, sz, grid } = m;
  const cols = x1 - x0 + 1, rows = z1 - z0 + 1, base = y * sz * sx;
  const U = 10, mL = AXIS_L / c * U, mT = AXIS_T / c * U;       // svg units: 1 cell = 10
  const paths = new Map(), here = new Map();
  let text = '', n = 0, lo = '', hi = '';                       // lo/hi: half-block quarters (bottom half only / top half only)
  const slash = ['', ''];                                       // their slashes: [on hi quarters (light), on lo quarters (dark)]
  for (let z = z0; z <= z1; z++) {
    const ry = mT + (z - z0) * U;
    let xs = '', chars = '', run = null; // run: [startX, len, id]
    const flush = () => {
      if (!run) return;
      const [rx, len, id] = run;
      let p = paths.get(id); if (!p) paths.set(id, p = []);
      p.push(`M${r1(mL + (rx - x0) * U)} ${r1(ry)}h${len * U}v${U}h${-len * U}z`);
      run = null;
    };
    for (let x = x0; x <= x1; x++) {
      const b = grid[base + z * sx + x];
      if (b < 0) { flush(); continue; }
      const id = ids[b];
      here.set(id, (here.get(id) || 0) + 1); n++;
      const s = shapeOf.get(id);
      if (s) for (let q = 0; q < 4; q++) { // a half block seen from above: stripe the quarters that are only half full
        const l = OCC[s] >> q & 1, h = OCC[s] >> (4 + q) & 1;
        if (l === h) continue;
        const qx = r1(mL + (x - x0 + (q & 1) / 2) * U), qy = r1(ry + (q >> 1) * U / 2);
        if (l) lo += `M${qx} ${qy}h5v5h-5z`; else hi += `M${qx} ${qy}h5v5h-5z`;
        slash[l] += `M${qx} ${r1(qy + 5)}l5 -5`;
      }
      if (run && run[2] === id && run[0] + run[1] === x) run[1]++;
      else { flush(); run = [x, 1, id]; }
      xs += (xs ? ' ' : '') + r1(mL + (x - x0 + 0.5) * U); chars += symOf.get(id);
    }
    flush();
    if (chars) text += `<text x="${xs}" y="${r1(ry + 8.2)}">${esc(chars)}</text>`;
  }
  const wU = mL + cols * U, hU = mT + rows * U;
  // grid lines: thin every cell, thick at multiples of 5 (absolute coordinates)
  let thin = '', thick = '', lab = '';
  for (let x = x0; x <= x1 + 1; x++) {
    const px = r1(mL + (x - x0) * U), seg = `M${px} ${r1(mT)}V${r1(hU)}`;
    if (x % 5 === 0) thick += seg; else thin += seg;
    if (x % 5 === 0 && x <= x1) lab += `<text class="ax" x="${px + 1}" y="${r1(mT - 2.5)}">${x}</text>`;
  }
  for (let z = z0; z <= z1 + 1; z++) {
    const py = r1(mT + (z - z0) * U), seg = `M${r1(mL)} ${py}H${r1(wU)}`;
    if (z % 5 === 0) thick += seg; else thin += seg;
    if (z % 5 === 0 && z <= z1) lab += `<text class="ax r" x="${r1(mL - 2)}" y="${r1(py + 7)}">${z}</text>`;
  }
  const fills = [...paths].sort((a, b) => a[0] < b[0] ? -1 : 1)
    .map(([id, p]) => `<path fill="rgb(${info.get(id).rgb})" d="${p.join('')}"/>`).join('');
  const svg = `<svg class="grid" viewBox="0 0 ${r1(wU)} ${r1(hU)}" width="${r1(cols * c + AXIS_L)}mm" height="${r1(rows * c + AXIS_T)}mm" xmlns="http://www.w3.org/2000/svg">`
    + `<g class="fills">${fills}</g>${lo ? `<path class="lo" d="${lo}"/><path class="sl" d="${slash[1]}"/>` : ''}${hi ? `<path class="hi" d="${hi}"/><path class="sh" d="${slash[0]}"/>` : ''}<path class="thin" d="${thin}"/><path class="thick" d="${thick}"/><g class="glyphs">${text}</g>${lab}</svg>`;

  // legend below the grid, or (a grid too wide to pair with another unit) beside it, so the unit fills the page width
  const gw = cols * c + AXIS_L, gh = AXIS_T + rows * c + FRONT, side = PAGE_W - gw - PAD - 2;
  const right = gw + PAD > (PAGE_W - GAP) / 2 && side >= LEG_COL;
  const lcols = right ? Math.max(1, Math.min(Math.floor(side / LEG_COL), Math.ceil(here.size / Math.max(1, Math.floor(gh / LEG_ROW)))))
    : Math.max(1, Math.floor((Math.max(gw + PAD, 80) - PAD) / LEG_COL));
  const unitW = right ? gw + PAD + 2 + lcols * LEG_COL : Math.max(gw + PAD, 80);
  const legend = [...here].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([id, k]) => `<li data-id="${esc(id)}" data-n="${k}"><i class="sw" style="background:rgb(${info.get(id).rgb})"></i><b>${esc(symOf.get(id))}</b><span>${legendName(id, shapeOf)}</span><em>${fmt(k)}</em></li>`).join('');
  const legH = Math.ceil(here.size / lcols) * LEG_ROW + 1;
  const part = nx * nz > 1 ? ` · part ${tz * nx + tx + 1} of ${nx * nz} (x ${x0}–${x1}, z ${z0}–${z1})` : '';
  const first = tx === 0 && tz === 0;
  const h = HEAD + (right ? Math.max(gh, legH) : gh + legH) + PAD;
  const body = `${svg}<div class="front" style="width:${r1(gw)}mm">▼ FRONT (south)</div>`, lg = `<ul class="lg" style="grid-template-columns:repeat(${lcols},${right ? LEG_COL + 'mm' : '1fr'})">${legend}</ul>`;
  return {
    w: unitW, h, html:
    `<section class="unit" style="width:${r1(unitW)}mm" data-layer="${y + 1}" data-layer-total="${total}" data-count="${n}">`
    + `<div class="uh"><b>${head}</b>${first || nx * nz === 1 ? ` · ${fmt(total)} blocks` : ''} · height ${y}${part}</div>`
    + (right ? `<div class="ub"><div>${body}</div>${lg}</div>` : body + lg) + `</section>`,
  };
}
// Legend text: a half block leads with a short shape tag (the name may be cut short, the shape never is):
// ▄ bottom slab, ▀ top slab, ▲N stairs with the tall side north, ▼N the same stairs upside down.
function legendName(id, shapeOf) {
  const s = shapeOf.get(id);
  if (!s) return esc(nice(id));
  const d = decode(s), tag = d.kind === 'slab' ? (d.half ? '▀' : '▄') : (d.half ? '▼' : '▲') + 'NESW'[d.facing];
  return `<i class="t" title="${esc(nice(id))}">${tag}</i>${esc(nice(id.replace(/ \(.*\)$/, '')))}`; // title: the full state name
}

// Shelf packer: units keep their order; a shelf is a left-to-right row; a page is shelves stacked.
export function pack(units, pageW = PAGE_W, pageH = PAGE_H, gap = GAP) {
  const pages = [];
  let page = null, shelf = null, used = 0;
  const newPage = () => { page = { shelves: [] }; pages.push(page); used = 0; shelf = null; };
  for (const u of units) {
    if (!page) newPage();
    if (shelf && shelf.w + gap + u.w <= pageW && used - shelf.h + Math.max(shelf.h, u.h) <= pageH) {
      shelf.units.push(u); shelf.w += gap + u.w; used += Math.max(shelf.h, u.h) - shelf.h; shelf.h = Math.max(shelf.h, u.h);
      continue;
    }
    const gp = page.shelves.length ? gap : 0;
    if (used + gp + u.h > pageH) { newPage(); shelf = null; }
    const g2 = page.shelves.length ? gap : 0;
    shelf = { w: u.w, h: u.h, units: [u] }; page.shelves.push(shelf); used += g2 + u.h;
  }
  return pages;
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#8a8f98;font:3.1mm/1.25 system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:210mm;max-width:calc(100% - 4mm);min-height:270mm;margin:8mm auto;padding:10mm;background:#fff;box-shadow:0 1mm 4mm #0006;overflow:hidden}
h1{font-size:9mm;margin:0 0 2mm}h2{font-size:5.5mm;margin:0 0 3mm}h2 small{font-size:3mm;font-weight:400;color:#555}
.sub{color:#444;font-size:4mm;margin:0 0 6mm}
.hero{display:flex;gap:4mm;margin:0 0 6mm}.hero figure{margin:0;flex:1;min-width:0}
.hero img{width:100%;height:78mm;object-fit:contain;background:#eee;border:.2mm solid #999;display:block}
.hero figcaption{font-size:2.8mm;color:#555;margin-top:1mm}
.facts{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:0 0 6mm}
.facts div{border:.3mm solid #222;padding:2.5mm;border-radius:1.5mm}.facts b{display:block;font-size:6mm}.facts span{font-size:2.8mm;color:#444}
.note{border-left:1.2mm solid #222;padding:1mm 3mm;margin:3mm 0;font-size:3.4mm}
.how li{margin:1mm 0}
table{border-collapse:collapse;width:100%}th,td{padding:0 1.5mm;height:5mm;text-align:left;border-bottom:.15mm solid #bbb;font-size:3.1mm}
th{font-size:2.8mm;color:#444;border-bottom:.4mm solid #222}.n{text-align:right;font-variant-numeric:tabular-nums}
tr.gh td{background:#eee;font-weight:700;border-bottom:.3mm solid #666}tr.gh small{font-weight:400;color:#555}
tfoot td{font-weight:700;border-top:.4mm solid #222}
.sw{display:inline-block;width:3.2mm;height:3.2mm;border:.2mm solid #000;vertical-align:middle;flex:none}
.shelf{display:flex;gap:4mm;align-items:flex-start;margin-bottom:4mm}
.unit{border:.25mm solid #888;padding:1mm 1.5mm 0;break-inside:avoid;overflow:hidden}
.uh{height:${HEAD}mm;font-size:3.3mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.unit.empty{height:11mm}.grid{display:block}.grid text{font:${GLYPH}px/1 ui-monospace,Menlo,Consolas,monospace;font-weight:700;text-anchor:middle;fill:#000;stroke:#fff;stroke-width:1;paint-order:stroke}
.grid text.ax{font:6px sans-serif;font-weight:400;text-anchor:start;stroke:none;fill:#000}.grid text.ax.r{text-anchor:end}
.grid .lo{fill:#fff;fill-opacity:.55}.grid .hi{fill:#000;fill-opacity:.45}.grid .sl{stroke:#000;stroke-width:.9;fill:none}.grid .sh{stroke:#fff;stroke-width:.9;fill:none}.grid .thin{stroke:#0004;stroke-width:.5;fill:none}.grid .thick{stroke:#000;stroke-width:1.6;fill:none}
.front{height:${FRONT}mm;text-align:center;font-size:3mm;font-weight:700;letter-spacing:.3mm;border-top:.5mm solid #000;padding-top:.6mm;margin-left:0}
.lg{list-style:none;margin:0;padding:0;display:grid;column-gap:2mm}
.lg li{display:flex;align-items:center;gap:1mm;height:${LEG_ROW}mm;font-size:2.5mm;white-space:nowrap;overflow:hidden}
.lg .sw{width:2.6mm;height:2.6mm}.lg b{width:2.6mm;text-align:center;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:3mm}
.lg span{flex:1;overflow:hidden;text-overflow:ellipsis}.lg .t{font-style:normal;font-weight:700;margin-right:.6mm}.ub{display:flex;gap:2mm;align-items:flex-start}.lg em{font-style:normal;color:#333}
@media print{
@page{margin:10mm}
body{background:none}
.page{width:auto;max-width:none;min-height:0;margin:0;padding:0;box-shadow:none;overflow:visible;break-after:page;page-break-after:always}
.page:last-child{break-after:auto;page-break-after:auto}
.unit,tr{break-inside:avoid}
}`;

export function buildGuide(model, BLOCKS, opts = {}) {
  const { sx, sy, sz, grid } = model;
  // palette index -> id, only for the indexes the grid really uses
  const ids = new Array(BLOCKS.length), info = new Map();
  for (let i = 0; i < BLOCKS.length; i++) { ids[i] = BLOCKS[i].id; info.set(BLOCKS[i].id, { rgb: BLOCKS[i].rgb }); }
  // w9-halfblocks: each slab/stair state gets its own letter in the layer grids, each slab/stair item its own shopping row
  let lgrid = grid, item = ids;
  const shapeOf = new Map(); // state label -> shape code, for the striped half-block quarters
  if (model.shape) {
    const key = new Map();
    item = ids.slice(); lgrid = Int32Array.from(grid);
    for (let i = 0; i < grid.length; i++) {
      const b = grid[i], s = model.shape[i];
      if (b < 0 || !s) continue;
      if (!key.has(b * 64 + s)) {
        const label = stateLabel(b, s), it = itemId(b, s);
        key.set(b * 64 + s, ids.length); ids.push(label); item.push(it); shapeOf.set(label, s);
        info.set(label, { rgb: BLOCKS[b].rgb }); info.set(it, { rgb: BLOCKS[b].rgb });
      }
      lgrid[i] = key.get(b * 64 + s);
    }
  }
  const { units, perLayer } = layerUnits({ sx, sy, sz, grid: lgrid }, ids, info, shapeOf);
  const totals = new Map();
  let total = 0;
  for (let i = 0; i < grid.length; i++) { const b = lgrid[i]; if (b >= 0) { totals.set(item[b], (totals.get(item[b]) || 0) + 1); total++; } }
  const shop = shopPages(shopRows(totals, info), total);
  const pages = pack(units);
  const nPages = 1 + shop.length + pages.length;
  const title = esc(opts.title || 'Blockshot build guide');
  const img = (src, cap) => src ? `<figure><img src="${esc(src)}" alt=""><figcaption>${cap}</figcaption></figure>` : '';
  const cover = `<div class="page cover" data-kind="cover"><h1>${title}</h1><p class="sub">Survival build guide · ${nPages} pages</p>`
    + (opts.photo || opts.render ? `<div class="hero">${img(opts.photo, 'The photo')}${img(opts.render, 'The finished build, seen from the front-right')}</div>` : '')
    + `<div class="facts"><div><b>${sx} × ${sy} × ${sz}</b><span>wide × tall × deep (blocks)</span></div>`
    + `<div><b>${fmt(total)}</b><span>blocks in total</span></div><div><b>${totals.size}</b><span>kinds of block</span></div>`
    + `<div><b>${fmt(Math.ceil(total / 1728))}</b><span>shulker boxes if full (${stacksOf(total)} stacks)</span></div></div>`
    + `<p class="note"><b>The front of the build faces south.</b> Stand south of it, looking north. In every grid the bottom edge is the front (south) and the top edge is the back (north).</p>`
    + `<ol class="how"><li>Collect everything on the shopping list (next page).</li>`
    + `<li>Build one layer at a time, bottom (layer 1) to top (layer ${sy}).</li>`
    + `<li>In each grid, the letter in a cell says which block goes there; the key under the grid names the letters. Letters are per layer, so they change from layer to layer.</li>`
    + `<li>Numbers along the edges are block coordinates, marked every 5 blocks. Only the part of a layer that has blocks is drawn. A wide layer is split into parts.</li>`
    + (shapeOf.size ? `<li>Marked quarters are half blocks seen from above. A lighter quarter with a dark slash: only the bottom half is filled there (a slab, or the low step of a stair). A darker quarter with a light slash: only the top half (an upside-down slab or stair). In the key, ▄ is a bottom slab, ▀ a top slab, ▲N stairs with the tall side to the north (N, E, S, W), and ▼N the same stairs upside down.</li>` : '')
    + `</ol></div>`;
  const body = pages.map(p => `<div class="page layers" data-kind="layers">${p.shelves.map(s => `<div class="shelf">${s.units.map(u => u.html).join('')}</div>`).join('')}</div>`).join('');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>`
    + `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS}</style></head>`
    + `<body data-pages="${nPages}" data-total="${total}" data-layers="${sy}">${cover}${shop.join('')}${body}</body></html>`;
  return { html, pages: nPages, layerPages: pages.length, shopPages: shop.length, units: units.length, total, perLayer, totals };
}

// ---------- browser side: button + in-page print overlay ----------
export function openOverlay(html, doc = document, back = doc.activeElement) { // back: gets focus again on close
  const wrap = doc.createElement('div');
  wrap.id = 'guide-overlay';
  wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Build guide');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#222;display:flex;flex-direction:column';
  const bar = doc.createElement('div');
  bar.style.cssText = 'display:flex;gap:10px;align-items:center;padding:8px 12px;background:#111;color:#eee;font:14px system-ui';
  bar.innerHTML = '<b>Build guide</b><span style="flex:1 1 0;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#aaa">Print, then choose "Save as PDF" as the printer. Paper size A4 or Letter both work.</span><button id="guide-print">Print / Save as PDF</button><button id="guide-close">Close</button>';
  const fr = doc.createElement('iframe');
  fr.style.cssText = 'flex:1;border:0;background:#8a8f98';
  fr.srcdoc = html;
  wrap.append(bar, fr); doc.body.append(wrap);
  const esc = e => { if (e.key === 'Escape') close(); };
  const close = () => { wrap.remove(); doc.removeEventListener('keydown', esc); back?.focus?.(); };
  doc.addEventListener('keydown', esc);
  fr.addEventListener('load', () => fr.contentWindow.addEventListener('keydown', esc)); // Esc pressed inside the guide pages
  bar.querySelector('#guide-close').onclick = close;
  bar.querySelector('#guide-close').focus();
  bar.querySelector('#guide-print').onclick = () => { fr.contentWindow.focus(); fr.contentWindow.print(); };
  return { wrap, frame: fr, close };
}

const shrink = (img, side) => {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, k = Math.min(1, side / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
};

// slot: element to append the button to. getModel() -> model|null. getPhoto() -> <img>|null.
// getRender() -> Promise<dataURL|null> (3/4 view of the build).
export function mountGuide({ slot, getModel, getPhoto, getRender, BLOCKS }) {
  const btn = document.createElement('button');
  btn.className = 'go'; btn.id = 'dlGuide'; btn.textContent = 'Printable guide';
  btn.title = 'Shopping list and layer-by-layer pages, ready to print or save as PDF';
  const row = slot.querySelector('.row') || slot;
  row.append(btn);
  btn.addEventListener('click', async () => {
    const m = getModel(); if (!m) return;
    lock(btn, 'busy'); btn.textContent = 'Making the guide…'; // waits for a share clip that is still rendering
    try {
      const ph = getPhoto && getPhoto();
      let render = null;
      try { render = getRender ? await getRender() : null; } catch (e) { console.error('guide render', e); }
      const g = buildGuide(m, BLOCKS, { photo: ph ? shrink(ph, 900) : null, render });
      openOverlay(g.html, document, btn);
    } finally { lock(btn, 'busy', false); btn.textContent = 'Printable guide'; }
  });
  return btn;
}
