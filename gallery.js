// Prebaked example builds: a photo plus the depth the real model gave for it, so the first
// visitor sees a 3D build at once with no model download. The build itself is not stored:
// app.js runs the normal worker pipeline on photo + depth, so it stays live (sliders, palette).
// Files live in gallery/ and are made by tools/bake (rerun it to re-bake every item).
//
// Item: { id, title, what, mode, mask?, credit: { author, licence, url }, settings: { w, d, c, t, solid } }
//   gallery/<id>.webp        photo, longest side 600
//   gallery/<id>-t.webp      strip thumbnail, longest side 160
//   gallery/<id>-depth.png   8-bit grey depth from Depth Anything V2 small (white = near), as the model gave it
//   gallery/<id>-mask.png    (item.mask) the cutout model's subject mask as 8-bit grey alpha (cutout.js toMask),
//                            so the example opens as a statue with no model download
// mode: the Build-as mode it opens in. what: the share title word ("My <what> in Minecraft").
// Settings are slider values only; the palette is whatever the visitor has picked.
// Re-bake: depth with tools/bake (README in its files); masks and the song thumbnail with test/browser.mjs.

export const ITEMS = [ // order = strip order; the first one is shown on arrival
  { id: 'bulldog', title: 'Bulldog', what: 'bulldog', mode: 'statue', mask: true, credit: { author: 'Asmadeus', licence: 'Public domain', url: 'https://commons.wikimedia.org/wiki/File:Clyde_The_Bulldog.jpg' }, settings: { w: 96, d: 20, c: 25, t: 60, solid: false } },
  { id: 'tama', title: '1947 Tama car', what: 'car', mode: 'statue', mask: true, credit: { author: 'TTTNIS', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:1947_Tama.jpg' }, settings: { w: 96, d: 20, c: 30, t: 60, solid: false } },
  { id: 'trulli', title: 'Trulli house', what: 'house', mode: 'statue', mask: true, credit: { author: 'Bernard Gagnon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Alberobello,_Italy_03.jpg' }, settings: { w: 96, d: 20, c: 20, t: 60, solid: false } },
  { id: 'basilica', title: 'Basilica', what: 'church', mode: 'relief', credit: { author: 'Bernard Gagnon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Basilica_of_Our_Lady_of_the_Angels,_Cartago_01.jpg' }, settings: { w: 120, d: 28, c: 10, t: 60, solid: false } },
  { id: 'mosaic', title: 'Roman bird mosaic', what: 'mosaic', mode: 'mural', credit: { author: 'Jebulon', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:MANNapoli_114281_birds_drinking_mosaic.jpg' }, settings: { w: 96, d: 10, c: 0, t: 60, solid: false } },
  { id: 'river', title: 'Hupa river, 1923', what: 'photo', mode: 'relief', credit: { author: 'Edward S. Curtis', licence: 'Public domain', url: 'https://commons.wikimedia.org/wiki/File:A_smoky_day_at_the_Sugar_Bowl--Hupa.jpg' }, settings: { w: 96, d: 24, c: 0, t: 60, solid: false } },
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

// Grey PNG -> the cutout mask shape cutout.cutImage takes: { canvas (alpha = grey), box: [x0, y0, x1, y1] in 0..1 }.
// The box is where alpha > 127, the same rule as cutout.js toMask (logit > 0).
export async function decodeMask(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const w = bmp.width, h = bmp.height, c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0); bmp.close();
  const img = g.getImageData(0, 0, w, h), px = img.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let p = 0; p < w * h; p++) {
    const a = px[p * 4]; px[p * 4] = px[p * 4 + 1] = px[p * 4 + 2] = 0; px[p * 4 + 3] = a;
    if (a > 127) { const x = p % w, y = (p / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, box: x1 < 0 ? [0, 0, 1, 1] : [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h] };
}

const loaded = new Map();
// Photo + depth (+ mask) for one item (cached). Returns { item, img, url, depth, mask }.
export function load(item) {
  if (!loaded.has(item.id)) {
    const url = file(item.id, '.webp');
    const p = Promise.all([loadImage(url), decodeDepth(file(item.id, '-depth.png')), item.mask ? decodeMask(file(item.id, '-mask.png')) : null])
      .then(([img, depth, mask]) => ({ item, img, url, depth, mask }));
    p.catch(() => loaded.delete(item.id));
    loaded.set(item.id, p);
  }
  return loaded.get(item.id);
}
// W16: the first item's first build input, prebaked: gallery/<id>-job.bin holds exactly what app.js would send the
// worker for it at its settings (the cut-out photo downscaled to w x h RGBA, and the depth resampled to w x h), so the
// first 3D frame needs no image decode, cutout or canvas readback (each one a GPU round trip on a phone). The photo,
// depth and mask still load, after that first frame. Fetched while three.js and the rest of the page load.
// Format: 'BSJ1', u16 w, u16 h, 32-byte sha256 of the sources (jobHash), then w*h*4 RGBA bytes, then w*h float32 depth.
// Re-bake (after a change to the item's photo, depth, mask or settings): node test/browser.mjs job <url> gallery/<id>-job.bin
export const JOB_HEAD = 40;
export const firstJob = fetch(file(ITEMS[0].id, '-job.bin')).then(r => r.ok ? r.arrayBuffer() : null).then(b => {
  const v = b && new DataView(b), w = v?.getUint16(4, true), h = v?.getUint16(6, true);
  if (!v || String.fromCharCode(...new Uint8Array(b, 0, 4)) !== 'BSJ1' || w !== ITEMS[0].settings.w || b.byteLength !== JOB_HEAD + w * h * 8) return null;
  return { w, h, rgba: new Uint8ClampedArray(b, JOB_HEAD, w * h * 4), depth: new Float32Array(b, JOB_HEAD + w * h * 4, w * h) };
}).catch(() => null);

const CSS = `
.gal{min-width:0}
.gal-row{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 8px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.gal-row button{flex:0 0 auto;width:auto;min-height:0;padding:0;border:2px solid transparent;border-radius:10px;background:var(--card);overflow:hidden;cursor:pointer;scroll-snap-align:start;position:relative}
.gal-row button[aria-pressed=true]{border-color:var(--acc)}
.gal-row img{display:block;height:84px;width:auto;max-width:150px;object-fit:cover}
.gal-row span{position:absolute;left:0;right:0;bottom:0;font-size:12px;line-height:1.2;padding:3px 6px;background:#000a;color:#fff;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gal-row .own{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:88px;width:120px;padding:0 10px;background:var(--ink);color:var(--bg);font-weight:600;font-size:15px;line-height:1.2;border:0}
.gal-row .song span{background:#3a1d6ecc}
.gal-row .own b{font-size:26px;line-height:1}
.gal-credit{font-size:13px;color:var(--mute);margin:0 2px}
.gal-credit a{color:inherit}
@media(max-width:820px){.gal-row img{height:64px}.gal-row .own{height:68px;width:104px;font-size:14px}}
`;

// Draw the strip right under the 3D view `view`, so examples and "Try your own photo" are on the first screen.
// onPick(item) when an example is chosen; onOwn() for "Try your own photo"; onSong() for the song card
// (second in the strip, so it shows on a phone's first screen).
// Returns { select(id | null) } to mark the item on show (null = the visitor's own photo, 'song' = the song card).
export function mount(view, { onPick, onOwn, onSong }) {
  const style = document.createElement('style'); style.textContent = CSS;
  const box = document.createElement('section'); box.className = 'gal'; box.setAttribute('aria-label', 'Example builds');
  const row = document.createElement('div'); row.className = 'gal-row';
  const credit = document.createElement('p'); credit.className = 'gal-credit';
  const own = document.createElement('button'); own.className = 'own'; own.type = 'button';
  own.innerHTML = '<b aria-hidden="true">+</b>Your own photo';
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
    if (it === ITEMS[0] && onSong) { // the song example card
      const sb = document.createElement('button'); sb.type = 'button'; sb.className = 'song'; sb.title = 'Song → note-block machine';
      sb.innerHTML = `<img src="${file('song', '-t.webp')}" alt="" decoding="async" loading="lazy"><span>🎵 Song</span>`;
      sb.addEventListener('click', onSong);
      btns.set('song', sb); row.append(sb);
    }
  }
  box.append(style, row, credit);
  view.after(box);
  return {
    select(id) {
      for (const [k, b] of btns) b.setAttribute('aria-pressed', String(k === id));
      const it = ITEMS.find(x => x.id === id);
      credit.textContent = '';
      if (!it) { if (id === 'song') credit.textContent = 'Example: Ode to Joy (Beethoven, public domain) as a note-block machine.'; return; }
      const a = document.createElement('a'); a.href = it.credit.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = `${it.title}: photo by ${it.credit.author}, ${it.credit.licence}`;
      credit.append('Example: ', a);
    },
  };
}
