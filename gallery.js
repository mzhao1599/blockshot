// Prebaked example builds: a photo plus the depth the real model gave for it, so the first
// visitor sees a 3D build at once with no model download. The build itself is not stored:
// app.js runs the normal worker pipeline on photo + depth, so it stays live (sliders, palette).
// Files live in gallery/ and are made by tools/bake (rerun it to re-bake every item).
//
// Item: { id, title, credit: { author, licence, url }, settings: { w, d, c, t, solid } }
//   gallery/<id>.webp        photo, longest side 600
//   gallery/<id>-t.webp      strip thumbnail, longest side 160
//   gallery/<id>-depth.png   8-bit grey depth from Depth Anything V2 small (white = near), as the model gave it
//   mask (later): gallery/<id>-mask.png, listed as item.mask = true, for the cutout lane.
// Settings are slider values only; the palette is whatever the visitor has picked.

export const ITEMS = [ // order = strip order; the first one is shown on arrival
  { id: 'bulldog', title: 'Bulldog', credit: { author: 'Asmadeus', licence: 'Public domain', url: 'https://commons.wikimedia.org/wiki/File:Clyde_The_Bulldog.jpg' }, settings: { w: 96, d: 30, c: 25, t: 60, solid: false } },
  { id: 'tama', title: '1947 Tama car', credit: { author: 'TTTNIS', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:1947_Tama.jpg' }, settings: { w: 120, d: 24, c: 30, t: 60, solid: false } },
  { id: 'trulli', title: 'Trulli houses', credit: { author: 'Bernard Gagnon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Alberobello,_Italy_03.jpg' }, settings: { w: 120, d: 32, c: 20, t: 60, solid: false } },
  { id: 'basilica', title: 'Basilica', credit: { author: 'Bernard Gagnon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Basilica_of_Our_Lady_of_the_Angels,_Cartago_01.jpg' }, settings: { w: 120, d: 28, c: 10, t: 60, solid: false } },
  { id: 'mosaic', title: 'Roman bird mosaic', credit: { author: 'Jebulon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:MANNapoli_114281_birds_drinking_mosaic.jpg' }, settings: { w: 110, d: 10, c: 0, t: 60, solid: false } },
  { id: 'river', title: 'Hupa river, 1923', credit: { author: 'Edward S. Curtis', licence: 'Public domain', url: 'https://commons.wikimedia.org/wiki/File:A_smoky_day_at_the_Sugar_Bowl--Hupa.jpg' }, settings: { w: 96, d: 24, c: 0, t: 60, solid: false } },
];

const base = new URL('./gallery/', import.meta.url);
const file = (id, suffix) => new URL(id + suffix, base).href;

// onload, not img.decode(): decode() waits for a rendered frame, so it stalls in a tab that is not painting.
export function loadImage(url) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img); img.onerror = () => fail(new Error(`${url}: could not load`));
    img.src = url;
  });
}
// Grey PNG -> { data: Float32Array 0..255 (bigger = nearer), w, h }, the same shape depth.js returns.
export async function decodeDepth(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, bmp.width, bmp.height).data, data = new Float32Array(bmp.width * bmp.height);
  for (let p = 0; p < data.length; p++) data[p] = px[p * 4];
  bmp.close(); // frees the decoded pixels now (a closed bitmap reports 0 x 0, so read sizes from c)
  return { data, w: c.width, h: c.height };
}

const loaded = new Map();
// Photo + depth for one item (cached). Returns { item, img, url, depth }.
export function load(item) {
  if (!loaded.has(item.id)) {
    const url = file(item.id, '.webp');
    const p = Promise.all([loadImage(url), decodeDepth(file(item.id, '-depth.png'))]).then(([img, depth]) => ({ item, img, url, depth }));
    p.catch(() => loaded.delete(item.id));
    loaded.set(item.id, p);
  }
  return loaded.get(item.id);
}
// Start fetching the first item while three.js and the rest of the page load.
export const first = load(ITEMS[0]);

const CSS = `
.gal{grid-column:2;align-self:start;min-width:0}
main.has-gal{grid-template-rows:auto 1fr}main.has-gal>aside{grid-row:span 2}
.gal-row{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 8px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.gal-row button{flex:0 0 auto;width:auto;min-height:0;padding:0;border:2px solid transparent;border-radius:10px;background:var(--card);overflow:hidden;cursor:pointer;scroll-snap-align:start;position:relative}
.gal-row button[aria-pressed=true]{border-color:var(--acc)}
.gal-row img{display:block;height:84px;width:auto;max-width:150px;object-fit:cover}
.gal-row span{position:absolute;left:0;right:0;bottom:0;font-size:12px;line-height:1.2;padding:3px 6px;background:#000a;color:#fff;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gal-row .own{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:88px;width:120px;padding:0 10px;background:var(--acc);color:#1b0d00;font-weight:600;font-size:15px;line-height:1.2;border:0}
.gal-row .own b{font-size:26px;line-height:1}
.gal-credit{font-size:12px;color:var(--mute);margin:0 2px}
.gal-credit a{color:inherit}
@media(max-width:820px){.gal{grid-column:auto;order:-1}main.has-gal>aside{grid-row:auto}.gal-row img{height:64px}.gal-row .own{height:68px;width:104px;font-size:14px}}
`;

// Draw the strip right under the 3D view `view` (inside main's grid: column 2 on wide screens,
// right after the view on phones), so examples and "Try your own photo" are on the first screen.
// onPick(item) when an example is chosen; onOwn() for "Try your own photo".
// Returns { select(id | null) } to mark the item on show (null = the visitor's own photo).
export function mount(view, { onPick, onOwn }) {
  const style = document.createElement('style'); style.textContent = CSS;
  const box = document.createElement('section'); box.className = 'gal'; box.setAttribute('aria-label', 'Example builds');
  const row = document.createElement('div'); row.className = 'gal-row';
  const credit = document.createElement('p'); credit.className = 'gal-credit';
  const own = document.createElement('button'); own.className = 'own'; own.type = 'button';
  own.innerHTML = '<b>+</b>Try your own photo';
  own.addEventListener('click', onOwn);
  row.append(own);
  const btns = new Map();
  for (const it of ITEMS) {
    const b = document.createElement('button'); b.type = 'button'; b.title = it.title;
    const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    img.src = file(it.id, '-t.webp');
    const s = document.createElement('span'); s.textContent = it.title;
    b.append(img, s);
    b.addEventListener('click', () => onPick(it));
    btns.set(it.id, b); row.append(b);
  }
  box.append(style, row, credit);
  view.after(box); view.parentElement.classList.add('has-gal');
  return {
    select(id) {
      for (const [k, b] of btns) b.setAttribute('aria-pressed', String(k === id));
      const it = ITEMS.find(x => x.id === id);
      credit.textContent = '';
      if (!it) return;
      const a = document.createElement('a'); a.href = it.credit.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = `${it.title}: photo by ${it.credit.author}, ${it.credit.licence}`;
      credit.append('Example: ', a);
    },
  };
}
