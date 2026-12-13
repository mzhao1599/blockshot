// DOM wiring only: inputs, sliders, status, shopping list, layer guide, export.
// Heavy work lives in pipeline.worker.js (blocks + voxels + mesh), view3d.js and depth.js.
import { BLOCKS, stacks, PALETTE_SIG } from './core.js';
import { mountInGame } from './ingame.js'; // w5a: no-mod game exports + install steps
import { materials, OCC } from './shapes.js'; // w9-halfblocks: slab/stair counts, half-block shapes seen from above
import { createView } from './view3d.js';
import * as depthModel from './depth.js';
import * as gallery from './gallery.js'; // W6: prebaked examples
import { mountGuide } from './guide.js'; // w12-guide hook
import { mountShare } from './share.js';
import * as cutout from './cutout.js'; // w3-likeness
import { mountMuseum } from './museum.js'; // w11-museum
import { MODES, isFlat } from './modes.js'; // w10-modes
import { mapDatapack, mapInfo, mapPixels, TILE } from './mapart.js'; // w10-modes
import { saveFile } from './save.js'; // w17: one download helper
import { lock } from './lock.js'; // w17 + w15-bedrock-modes

const $ = id => document.getElementById(id);
const S = { img: null, url: null, depth: null, m: null, layer: Infinity, busy: 0 };
const status = t => { $('status').textContent = stopped ? STOPPED : t; }; // a dead builder outranks every other message
const prog = f => { $('prog').style.width = (f * 100).toFixed(1) + '%'; };
// W16: the worker boots (fetches and runs its modules) while the page paints, then builds the first example
const worker = new Worker(new URL('./pipeline.worker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' }); // ?v=VERSION (MODULES.md)
// w5c: let the page paint before the 3D view and the example start. W16: the prebaked first build (index.html preloads it)
let view = null, share = null; // created at the end of this module (W16)
const [firstJob] = await Promise.all([gallery.firstJob, new Promise(r => requestAnimationFrame(() => setTimeout(r)))]);

// ---------- shopping list + layer guide ----------
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const nice = id => id.replace(/_/g, ' ');
function drawMats() {
  const m = S.m;
  const rows = [...materials(m)].map(([id, e]) => [id, e.n, e.rgb]).sort((a, b) => b[1] - a[1]); // w9-halfblocks: by item id
  $('mats').innerHTML = rows.map(([id, n, rgb]) => `<li><i style="background:rgb(${rgb})"></i><span>${esc(nice(id))}<small>${n >= 1728 ? (n / 1728).toFixed(1) + ' shulker boxes' : ''}</small></span><b>${n.toLocaleString()}<small>${stacks(n)}</small></b></li>`).join('');
  $('stats').textContent = `${m.sx} × ${m.sy} × ${m.sz} · ${m.total.toLocaleString()} blocks · ${rows.length} kinds`;
}
function halfMark(g, x, y, w, top) { // a half-block quarter: lighter + dark slash = bottom half only, darker + light slash = top half only
  g.fillStyle = top ? '#00000073' : '#ffffff8c'; g.fillRect(x, y, w, w);
  g.strokeStyle = top ? '#fff' : '#000'; g.lineWidth = Math.max(1, w / 6);
  g.beginPath(); g.moveTo(x, y + w); g.lineTo(x + w, y); g.stroke();
}
function drawLayer() {
  const m = S.m, per = m.sx * m.sz;
  let y = Math.min(S.layer, m.sy) - 1;
  if (S.layer >= m.sy) while (y > 0 && !m.grid.subarray(y * per, (y + 1) * per).some(b => b >= 0)) y--; // at the top: the highest layer with blocks
  const cv = $('layer'), cell = Math.max(3, Math.floor(640 / Math.max(m.sx, m.sz)));
  cv.width = m.sx * cell; cv.height = m.sz * cell;
  const g = cv.getContext('2d');
  const here = new Map(), h = cell / 2;
  for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
    const i = (y * m.sz + z) * m.sx + x, b = m.grid[i], s = m.shape ? m.shape[i] : 0;
    if (b < 0) continue;
    here.set(b, (here.get(b) || 0) + 1);
    g.fillStyle = `rgb(${BLOCKS[b].rgb})`;
    if (!s) g.fillRect(x * cell, z * cell, cell, cell);
    else for (let q = 0; q < 4; q++) { // a half block, seen from above: each quarter is full height, bottom half only or top half only
      const lo = OCC[s] >> q & 1, hi = OCC[s] >> (4 + q) & 1, qx = x * cell + (q & 1) * h, qz = z * cell + (q >> 1) * h;
      if (!lo && !hi) continue;
      g.fillStyle = `rgb(${BLOCKS[b].rgb})`; g.fillRect(qx, qz, h, h);
      if (lo !== hi) halfMark(g, qx, qz, h, !lo);
    }
    if (cell >= 6) { g.strokeStyle = '#0003'; g.strokeRect(x * cell + 0.5, z * cell + 0.5, cell - 1, cell - 1); }
  }
  $('lv').textContent = `${y + 1} of ${m.sy}`;
  const top = [...here].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([b, n]) => `${n} ${nice(BLOCKS[b].id)}`).join(', ');
  $('layerInfo').textContent = here.size ? `${[...here.values()].reduce((a, b) => a + b, 0)} blocks: ${top}${here.size > 4 ? ', …' : ''}` : 'Empty layer';
}

// ---------- pipeline (runs in a worker; one job in flight, newest settings win) ----------
let px = { img: null, key: '', data: null };
function pixels(W, H) {
  const key = W + 'x' + H, src = source();
  if (px.img === src && px.key === key) return px.data;
  // two-step downscale for smoother averages
  const big = document.createElement('canvas'); big.width = W * 4; big.height = H * 4;
  const bg = big.getContext('2d'); bg.imageSmoothingQuality = 'high'; bg.drawImage(src, 0, 0, big.width, big.height);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, W, H);
  px = { img: src, key, data: g.getImageData(0, 0, W, H).data };
  return px.data;
}
let jobs = 0, inFlight = 0, dirty = false, validFrom = 0, sentAt = 0, sentDepth = false, sentTarget = null;
function rebuild() {
  if (S.song) { S.stale = true; return; } // song mode owns the view; build when it hands it back
  if (!S.img) { S.missed = true; return; } // W16: built once the photo is in (the first example's photo loads after its first frame)
  if (live.on) return; // the live mirror (live.js) owns the view while on
  if (stopped) return status(STOPPED);
  if (inFlight) { dirty = true; return; }
  dirty = false;
  const src = source(), iw = src.naturalWidth || src.width, ih = src.naturalHeight || src.height;
  let W = +$('w').value, H = Math.max(1, Math.round(W * ih / iw)); // a 1000x2 strip still gets one row
  if (H > 160) { W = Math.max(8, Math.round(W * 160 / H)); H = 160; }
  const map = S.mode === 'map'; // w10-modes: map art = the whole photo at exactly 128 x 128 per map
  if (map) [W, H] = mapTiles().map(n => n * TILE);
  const rgba = map ? coverPixels(W, H) : pixels(W, H), depth = map ? null : subjectOn() ? S.cut.depth : S.depth; // before inFlight: a throw here must not wedge the queue
  send(rgba, W, H, depth);
}
function send(rgba, W, H, depth) {
  const map = S.mode === 'map';
  inFlight = ++jobs; sentAt = performance.now(); sentDepth = !!depth; sentTarget = $('mcver').value; // w17: exports wait for a build for the picked game
  worker.postMessage({
    id: inFlight, rgba, w: W, h: H, depth,
    opts: { palette: $('pal').value, dither: +$('t').value / 100, maxDepth: +$('d').value, cut: +$('c').value / 100, solid: $('solid').checked,
      subject: subjectOn() && !map ? S.cut.ver : 0, statue: subjectOn() && $('statue').checked, // w3-likeness
      mode: S.mode, stair: $('mapStair').checked, // w10-modes
      smooth: $('smooth').checked && !isFlat(S.mode), // w9-halfblocks: statue and relief only
      target: $('mcver').value, levels: true }, // w5b-infra: blocks for the visitor's game; brighten very dark photos
  });
}
worker.onmessage = ({ data: r }) => {
  if (!view) return; // createView threw (no WebGL): its message stays in #status
  if (r.id !== inFlight) return;
  inFlight = 0;
  if (r.pal && r.pal !== PALETTE_SIG) { stopped = true; status(STOPPED); return; } // the worker holds another deploy's block list
  if (r.error) { console.error(r.error); if (r.id >= validFrom) status('Could not build this one. Try another photo or a smaller width.'); }
  else if (r.id >= validFrom && !live.on && !S.song) { // a reply in flight when live or song mode started is dropped
    const t0 = performance.now();
    const wasTop = !S.m || S.layer >= S.m.sy;
    S.m = r.model; S.m.target = sentTarget; // w17: which game pick it was built for
    const lr = $('layerR'); lr.max = S.m.sy;
    if (wasTop) S.layer = S.m.sy;
    lr.value = Math.min(S.layer, S.m.sy);
    S.mesh = r.mesh; view.setModel(S.m, r.mesh); view.setLayer(S.layer);
    const m = S.m, map = r.map; // W16: the lists below the view wait for the first frame (then: the next task)
    firstFrame.then(() => setTimeout(() => { if (S.m === m) { drawMats(); drawLayer(); drawMap(map); } })); // w10-modes: drawMap
    share.setReady(!!S.img && (sentDepth || S.noDepth || isFlat(S.mode))); // a flat clip only when depth can't come; W16: the clip needs the photo
    performance.measure('blockshot:build', { start: sentAt, detail: { ...r.ms, main: performance.now() - t0, tris: r.mesh.idx.length / 3 } });
    if (!performance.getEntriesByName('blockshot:first-build').length) firstBuild(); // W6
  }
  else if (r.id >= validFrom && S.song) S.stale = true; // dropped for song mode: build again on the way back
  if (dirty) rebuild();
  syncExport(); // w17
};
const STOPPED = 'The block builder stopped (a file failed to load, or Blockshot was just updated). Reload the page to try again.';
let stopped = false; // the worker failed to load or crashed: it will never reply
worker.onerror = e => { console.error('pipeline worker', e.message || e); inFlight = 0; stopped = true; status(STOPPED); syncExport(); };

const sizeRadios = document.querySelectorAll('[name=size]');
const labels = () => {
  $('wv').textContent = $('w').value;
  $('dv').textContent = subjectOn() && $('statue').checked ? '×' + (+$('d').value / 20).toFixed(2).replace(/0$/, '') : $('d').value + ' blocks'; // w3-likeness
  $('cv').textContent = $('c').value + '%'; $('tv').textContent = $('t').value + '%';
  const w = $('w').value;
  for (const r of sizeRadios) r.checked = r.value === w;
  $('sizeHint').textContent = `${w} blocks wide, so about ${w} m in the game (1 block = 1 m).${w <= 32 ? ' Quick to build by hand.' : w >= 128 ? ' Huge: best placed with the command.' : ''}`;
};
for (const id of ['w', 'd', 'c', 't']) $(id).addEventListener('input', () => { labels(); rebuild(); });
// size presets: each sets the width slider (Fine-tune shows the exact value)
for (const r of sizeRadios) r.addEventListener('change', () => { $('w').value = r.value; labels(); rebuild(); });
// w9-halfblocks: slabs and stairs on edges, on by default
$('solid').closest('label').insertAdjacentHTML('afterend', '<label class="check"><input type="checkbox" id="smooth" checked> Smooth edges (slabs &amp; stairs)</label>');
// w17: the "Which Minecraft do you play?" picker (#mcver) lives in the export sheet (ingame.js)
for (const id of ['pal', 'solid']) $(id).addEventListener('change', rebuild);
$('smooth').addEventListener('change', () => { rebuild(); syncExport(); }); // w17: the smoother-edges offer needs smooth on
$('layerR').addEventListener('input', e => { S.layer = +e.target.value; if (S.m) { view.setLayer(S.layer); drawLayer(); } });

// ---------- depth model (runs in the browser) ----------
let waitingFor = 0; // W6: show download progress only while a photo is waiting for the model
const onModelProgress = (l, t) => { if (waitingFor !== S.busy || !t) return; prog(l / t); status(`Downloading the depth AI (once): ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`); };
async function runDepth() {
  const mine = ++S.busy;
  try {
    waitingFor = mine;
    await depthModel.ensure(onModelProgress);
    waitingFor = 0;
    if (mine !== S.busy) return;
    status('Reading depth from the photo…'); prog(1);
    await new Promise(r => setTimeout(r, 30));
    const t0 = performance.now();
    const d = await depthModel.estimate(S.url);
    if (mine !== S.busy) return;
    S.depth = { ...d, ver: mine };
    status(`Done. Depth read in ${((performance.now() - t0) / 1000).toFixed(1)} s on your device. Drag the sliders to tune it.`);
    rebuild();
    if (!S.url.startsWith('data:')) { if (lazyOnly) depthModel.release(); runCutout(mine); } // w3-likeness: not for the drawn starter scene; phones: one model in memory at a time
  } catch (e) {
    console.error(e);
    if (mine !== S.busy) return;
    S.noDepth = true; if (!inFlight) share.setReady(true);
    status(waitingFor === mine ? 'The depth AI could not load here, so this is a flat build. Pixel-art mode still works.' : 'Could not read depth from this photo, so this is a flat build.');
  }
}

// ---------- inputs ----------
const MAX_SIDE = 2048; // cap decoded photos (phone memory); the build is at most 160 wide anyway
let picked = 0; // newest pick wins: a photo or example chosen later cancels one still loading
const BAD_PHOTO = "Couldn't open that file. It may be damaged, or an iPhone HEIC photo this browser can't read. Try a JPG or PNG (a screenshot works too).";
async function useImage(src) {
  const mine = ++picked;
  if (live.on) await liveApi.stop(); // a new photo ends the live mirror
  const free = () => { if (src.startsWith('blob:')) URL.revokeObjectURL(src); };
  let img;
  try {
    img = await gallery.loadImage(src); // onload, not decode(): decode() stalls in a tab that is not painting
    const big = Math.max(img.naturalWidth, img.naturalHeight);
    if (big > MAX_SIDE) {
      const k = MAX_SIDE / big, c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/webp', 0.95));
      if (!blob) throw new Error('could not shrink the photo');
      free(); src = URL.createObjectURL(blob);
      img = await gallery.loadImage(src);
    }
  } catch (e) { console.error(e); free(); if (mine === picked) status(BAD_PHOTO); return; }
  if (mine !== picked) { free(); return; }
  if (S.url && S.url.startsWith('blob:') && S.url !== src) URL.revokeObjectURL(S.url);
  S.img = img; S.url = src; S.depth = null; S.noDepth = false; S.cut = null; view.resetFraming(); showCut(); // w3-likeness: cut reset
  S.title = null; // w11-museum: own photo, the museum sign gets a default title
  share.setReady(false);
  validFrom = jobs + 1; // results for the old photo are dropped
  $('thumb').src = src; S.exampleId = null; document.body.classList.remove('on-example'); strip.select(null); $('shareWhat') && ($('shareWhat').value = '');
  setTop('photo');
  if (S.exampleMode) { S.exampleMode = false; setMode('statue'); } // an example's mode is not the visitor's choice
  status('Flat preview ready. Adding depth…');
  rebuild();
  runDepth();
}
function useFile(f) {
  if (!f) return;
  if (f.type && !f.type.startsWith('image/')) { status("That isn't a photo. Pick a JPG, PNG or WebP picture."); return; }
  useImage(URL.createObjectURL(f)); // no type (unknown extension): try it; a bad file gets a clear message
}
const drop = $('drop');
drop.addEventListener('click', () => $('file').click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
$('file').addEventListener('change', e => { useFile(e.target.files[0]); e.target.value = ''; }); // reset, so picking the same file again still fires
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
// a photo dropped anywhere on the page is used (the browser would otherwise open it and leave the page)
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); drop.classList.remove('over'); useFile(e.dataTransfer.files[0]); });
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])][0]; if (f) useFile(f); });

// ---------- export (ingame.js owns the buttons and install steps) ----------
// w17: the game pick is in the sheet. A new pick rebuilds; until that build is in, the downloads wait (a tap meanwhile
// would save the build for the old pick). Derived from state on every change, never a lock left set: a rebuild that
// never starts (song mode, live mirror, stopped builder) leaves nothing waiting.
const ig = mountInGame({ slot: $('slot-export'), getModel: () => S.m, onTarget: () => { rebuild(); syncExport(); },
  smoothable: () => $('smooth').checked && !isFlat(S.mode) });
function syncExport() {
  const busy = !!S.m && S.m.target !== $('mcver').value && !!(inFlight || dirty);
  ig.refresh(busy); lock($('dlMap'), 'retarget', busy);
}

// ---------- w12-guide hook: printable survival guide button (all logic lives in guide.js) ----------
mountGuide({
  slot: $('guideRow'), BLOCKS, getModel: () => S.m, getPhoto: () => S.img,
  getRender: async () => { // one frame from the front-right with every layer shown
    let url = null;
    await view.capture({ width: 900, height: 675, fps: 1, seconds: 1, path: () => ({ angle: 0.45, layer: 1 }), onFrame: c => { url = c.toDataURL('image/jpeg', 0.88); } });
    return url;
  },
});
// ---------- w11-museum hook: "Add to my museum" + museum downloads (all logic lives in museum.js) ----------
mountMuseum({
  slot: $('slot-export'), getModel: () => S.m, getTitle: () => S.title,
  getThumb: () => { // small photo of what was built (the cut-out subject when on), kept as a data URL
    const src = source(), w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, k = 152 / Math.max(w, h);
    const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.8);
  },
});
// ---------- w13-redstone hook: "Song -> note blocks" (all logic lives in song-ui.js), loaded after the photo flow ----------
// Song mode shares the main 3D view; its downloads live in the export sheet and its build guide below.
// Loaded after the first frame (or on the first switch to song mode), so it never competes with first paint.
let songP = null;
const songReady = () => songP ??= import('./song-ui.js').then(M => {
  const api = window.blockshotSong = M.mountSong({ slot: $('slot-song'), view, stats: $('stats'), sheet: $('sheetSong'), below: $('songBelow') }); // test handle
  new MutationObserver(() => { $('hearBtn').textContent = $('songStop').disabled ? '▶ Hear it' : '■ Stop'; })
    .observe($('songStop'), { attributes: true, attributeFilter: ['disabled'] });
  return api;
});
// ---------- share (share.js owns #slot-share; mounted after the 3D view, at the end) ----------

// ---------- start with a drawn scene so the page works at once ----------
function starter() {
  const c = document.createElement('canvas'); c.width = 480; c.height = 360;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, 260); sky.addColorStop(0, '#5fb4ff'); sky.addColorStop(1, '#cfeaff');
  g.fillStyle = sky; g.fillRect(0, 0, 480, 360);
  g.fillStyle = '#ffd34a'; g.beginPath(); g.arc(400, 70, 34, 0, 7); g.fill();
  g.fillStyle = '#5c9e35'; g.beginPath(); g.moveTo(0, 270); g.quadraticCurveTo(140, 200, 300, 260); g.quadraticCurveTo(400, 230, 480, 250); g.lineTo(480, 360); g.lineTo(0, 360); g.fill();
  g.fillStyle = '#b5523b'; g.fillRect(150, 190, 170, 110);
  g.fillStyle = '#5a2e22'; g.beginPath(); g.moveTo(135, 195); g.lineTo(235, 120); g.lineTo(335, 195); g.fill();
  g.fillStyle = '#6b4226'; g.fillRect(220, 240, 34, 60);
  g.fillStyle = '#bfe3ff'; g.fillRect(170, 215, 34, 30); g.fillRect(270, 215, 34, 30);
  g.fillStyle = '#6b4226'; g.fillRect(70, 200, 16, 80);
  g.fillStyle = '#2f7d2a'; g.beginPath(); g.arc(78, 185, 40, 0, 7); g.fill();
  return c.toDataURL('image/png');
}
// ---------- live webcam mirror (live.js owns it; this is its only hook) ----------
const live = { on: false }; // while on, photo builds wait; Stop calls rebuild()
let liveApi = null;
import('./live.js').then(L => L.mountLive({ slot: $('slot-input'), view, useImage, rebuild, status, live }))
  .then(api => { window.blockshotLive = liveApi = api; }); // test handle
// ---------- w3-likeness: subject cutout + statue controls (owner: w3-likeness) ----------
const TAP_HINT = 'Wrong thing? Tap the subject in the photo.', probe = new URLSearchParams(location.search).has('probe');
function source() { return subjectOn() ? S.cut.img : S.img; }
function subjectOn() { return !!(S.cut && S.cut.on); }
$('slot-controls').insertAdjacentHTML('afterbegin', `
<div id="cutBox" hidden>
  <div class="row" role="radiogroup" aria-label="What to build">
    <label class="check"><input type="radio" name="cutMode" value="subject" checked> Cut out the subject</label>
    <label class="check"><input type="radio" name="cutMode" value="scene"> Keep the whole scene</label>
  </div>
  <canvas id="cutView" tabindex="0" role="button" style="display:block;max-width:100%;max-height:220px;margin:6px auto 0;border-radius:8px;cursor:crosshair" aria-label="Your photo with the subject highlighted. Tap the subject if the wrong thing is picked. With a keyboard: arrow keys aim, Enter cuts out that spot."></canvas>
  <small id="cutHint" style="color:var(--mute)">${TAP_HINT}</small>
  <label class="check"><input type="checkbox" id="statue" checked> Statue: stands free, rounded back</label>
</div>`);
const cutHint = t => { $('cutHint').textContent = t; };
function showCut() {
  const on = subjectOn();
  $('cutBox').hidden = !S.cut;
  $('c').closest('label').hidden = on; // the depth cut is not needed when the subject is cut out
  $('statue').closest('label').hidden = true; // w10-modes: the Build-as picker drives #statue
  document.querySelector(`[name=cutMode][value=${on ? 'subject' : 'scene'}]`).checked = true;
  syncModes(); // w10-modes
  labels();
  if (!S.cut) return;
  const cv = $('cutView'), iw = S.img.naturalWidth, ih = S.img.naturalHeight, k = Math.min(1, 480 / Math.max(iw, ih));
  cv.width = Math.round(iw * k); cv.height = Math.round(ih * k);
  const g = cv.getContext('2d');
  g.drawImage(S.img, 0, 0, cv.width, cv.height);
  if (!S.cut.mask) return drawAim(g, cv);
  g.fillStyle = '#000a'; g.fillRect(0, 0, cv.width, cv.height); // dim, then draw the subject on top at full brightness
  const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
  const cg = c.getContext('2d');
  cg.drawImage(S.img, 0, 0, c.width, c.height);
  cg.globalCompositeOperation = 'destination-in'; cg.drawImage(S.cut.mask.canvas, 0, 0, c.width, c.height);
  g.drawImage(c, 0, 0);
  drawAim(g, cv);
}
function drawAim(g, cv) { if (aim) { g.strokeStyle = '#ff7a1a'; g.lineWidth = 3; g.beginPath(); g.arc(aim[0] * cv.width, aim[1] * cv.height, 12, 0, 7); g.stroke(); } } // keyboard aim
let aim = null; // keyboard aim point (0..1 of the photo) on #cutView
let cutVer = 0;
function setMask(mask, on) {
  const cut = cutout.cutImage(S.img, mask), ver = ++cutVer;
  S.cut = { mask, on, img: cut.canvas, depth: S.depth && cutout.cropDepth(S.depth, cut.box, S.depth.ver + '/' + ver), ver };
  showCut(); rebuild();
}
async function runCutout(mine) {
  S.cut = { on: false }; showCut(); cutHint('Finding the subject…');
  try {
    await cutout.ensure((l, t) => { if (!t) return; prog(l / t); status(`Downloading the cutout AI (once): ${(l / 1e6).toFixed(1)} of ${(t / 1e6).toFixed(1)} MB`); });
    if (mine !== S.busy) return;
    status('Finding the subject…');
    const r = await cutout.auto(S.url, S.depth);
    if (mine !== S.busy) return;
    status(r.found ? 'Done. The subject is cut out as a free-standing statue. Drag to spin it.' : 'Done. No clear subject, so this keeps the whole scene.'); prog(0);
    if (r.mask) setMask(r.mask, r.found); else showCut();
    cutHint(r.found ? TAP_HINT : 'No clear subject, so this keeps the whole scene. Tap something in the photo to cut it out.');
    if (probe) window.__cut = r.all; // candidate scores for the proof probe
  } catch (e) {
    console.error(e);
    if (mine === S.busy) { S.cut = null; showCut(); status('The cutout AI could not run here, so this keeps the whole scene.'); }
  }
}
for (const r of document.querySelectorAll('[name=cutMode]')) r.addEventListener('change', () => {
  if (!S.cut) return;
  if (r.value === 'subject' && !S.cut.mask) { cutHint('Tap the subject in the photo first.'); showCut(); return; }
  S.cut.on = r.value === 'subject'; showCut(); rebuild();
});
$('statue').addEventListener('change', () => { labels(); rebuild(); });
$('cutView').addEventListener('click', e => { const b = e.target.getBoundingClientRect(); pickAt((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height); });
$('cutView').addEventListener('keydown', e => { // a11y: arrows move the aim, Enter or Space cuts out that spot
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (d) { e.preventDefault(); aim = (aim || [0.5, 0.5]).map((v, i) => Math.min(1, Math.max(0, v + d[i] * 0.04))); showCut(); }
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickAt(...(aim || [0.5, 0.5])); }
});
$('cutView').addEventListener('blur', () => { if (aim) { aim = null; showCut(); } });
async function pickAt(nx, ny) {
  if (!S.cut || !S.depth) return;
  const mine = S.busy;
  cutHint('Cutting out what you tapped…');
  try {
    const r = await cutout.pick(S.url, nx, ny, S.depth);
    if (mine !== S.busy) return;
    setMask(r.mask, true);
    cutHint(TAP_HINT);
  } catch (err) { console.error(err); cutHint('That did not work. Try tapping again.'); }
}
// ---------- end w3-likeness ----------

// ---------- w10-modes: "Build as" picker (modes.js, mapart.js; owner: w10-modes) ----------
// Statue and Relief are the w3 builds (#statue is set from here); Mural, Ground and Map art are flat.
// Map art also shows exactly what the in-game map will show and downloads a datapack that snaps to the map grid.
S.mode = 'statue';
const LABELS = { statue: '<span aria-hidden="true">🗿</span> Statue', relief: '<span aria-hidden="true">🖼</span> Wall relief', mural: '<span aria-hidden="true">▦</span> Mural', ground: '<span aria-hidden="true">⬚</span> Floor', map: '<span aria-hidden="true">🗺</span> Map art' }; // names on the picker; w17: screen readers skip the emoji
document.head.insertAdjacentHTML('beforeend', `<style>
.modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.modes input{position:absolute;opacity:0;pointer-events:none}
.modes input+span{display:block;text-align:center;font-weight:600;padding:9px 8px;border:1px solid var(--edge,var(--line));border-radius:8px;background:var(--card);cursor:pointer;white-space:nowrap}
.modes input:checked+span{background:var(--acc);border-color:var(--acc);color:#1b0d00}
.modes input:disabled+span{opacity:.45;cursor:default}
#mapView{width:100%;image-rendering:pixelated;border-radius:6px;margin-top:6px;background:#000}
#mapHow{margin:4px 0 0;padding-left:18px;font-size:13px;color:var(--mute)}</style>`);
$('slot-controls').insertAdjacentHTML('afterbegin', `
<div id="modeBox">
  <span class="box-h" id="modeH">Build it as</span>
  <div class="modes" role="radiogroup" aria-labelledby="modeH">
    ${Object.entries(MODES).map(([v, t]) =>
      `<label><input type="radio" name="bmode" value="${v}"${v === 'statue' ? ' checked' : ''}><span>${LABELS[v] || t}</span></label>`).join('')}
  </div>
  <small id="modeHint" style="color:var(--mute)"></small>
  <div id="mapBox" hidden>
    <label>Size<select id="mapTiles"><option value="1x1">1 map (128 x 128 blocks)</option><option value="2x1">2 maps wide</option><option value="1x2">2 maps tall</option><option value="2x2">2 x 2 maps</option></select></label>
    <div class="row" role="radiogroup" aria-label="Map art style">
      <label class="check"><input type="radio" name="mapStyle" value="flat" checked> Flat: 1 layer</label>
      <label class="check"><input type="radio" name="mapStyle" id="mapStair" value="stair"> Staircase: 3x the shades</label>
    </div>
    <canvas id="mapView" aria-label="What the in-game map will show"></canvas>
    <small style="color:var(--mute)">Exactly what the map will show in Java Edition (lines = map edges).</small>
    <button class="go" id="dlMap" style="margin-top:6px">Map art datapack (snaps to the map grid)</button>
    <ol id="mapHow"></ol>
  </div>
</div>`);
const HINTS = {
  statue: 'The subject on its own, free-standing and rounded.', relief: 'The photo pops out of a wall, by depth.',
  mural: 'Flat upright picture, 1 block thick.', ground: 'Flat picture on the ground, 1 block thick. See it from above.',
  map: 'Made for in-game maps: hold a map over it and the map shows your photo. Java Edition only.', // w15-bedrock-modes
};
const mapTiles = () => $('mapTiles').value.split('x').map(Number);
function syncModes() {
  const statueOk = subjectOn(), m = S.mode;
  document.querySelector('[name=bmode][value=statue]').disabled = !statueOk;
  $('statue').checked = m === 'statue';
  $('modeHint').textContent = m === 'statue' && !statueOk ? 'Statue needs a cut-out subject, so this is a relief for now.' : HINTS[m];
  $('w').closest('label').hidden = m === 'map';
  $('sizeBox').hidden = m === 'map'; // map art is always 128 per map
  $('dlMap').hidden = m !== 'map'; // map art: the grid-snapping datapack leads the export sheet
  $('d').closest('label').hidden = isFlat(m);
  $('c').closest('label').hidden = subjectOn() || m === 'map';
  $('solid').closest('label').hidden = isFlat(m);
  $('smooth').closest('label').hidden = isFlat(m); // w9-halfblocks: flat builds stay full blocks
  $('mapBox').hidden = m !== 'map';
  syncExport(); // w17: the smoother-edges offer is for statue and relief only
  for (const b of document.querySelectorAll('button[data-f=bedrock], button[data-f=mcstructure]')) lock(b, 'w15-java-map', m === 'map'); // w15-bedrock-modes: Bedrock maps draw other colors and nothing snaps to the map grid
}
function setMode(v) { S.mode = v; document.querySelector(`[name=bmode][value=${v}]`).checked = true; syncModes(); labels(); }
for (const r of document.querySelectorAll('[name=bmode]')) r.addEventListener('change', () => { S.exampleMode = false; setMode(r.value); rebuild(); });
for (const r of document.querySelectorAll('[name=mapStyle]')) r.addEventListener('change', rebuild);
$('mapTiles').addEventListener('change', rebuild);
// the whole photo, centre-cropped to the map's shape (a map has no empty pixels)
let cover = { img: null, key: '', data: null };
function coverPixels(W, H) {
  if (cover.img === S.img && cover.key === W + 'x' + H) return cover.data;
  const iw = S.img.naturalWidth || S.img.width, ih = S.img.naturalHeight || S.img.height, k = Math.max(W / iw, H / ih);
  const big = document.createElement('canvas'); big.width = W * 4; big.height = H * 4; // two steps, like pixels()
  const bg = big.getContext('2d'); bg.imageSmoothingQuality = 'high';
  bg.drawImage(S.img, (W - iw * k) * 2, (H - ih * k) * 2, iw * k * 4, ih * k * 4);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high';
  g.drawImage(big, 0, 0, W, H);
  cover = { img: S.img, key: W + 'x' + H, data: g.getImageData(0, 0, W, H).data };
  return cover.data;
}
function drawMap(bytes) {
  if (!bytes || S.mode !== 'map') return;
  const m = S.m, W = m.sx, H = m.sz - 1, k = 3, cv = $('mapView');
  cv.width = W * k; cv.height = H * k;
  const t = document.createElement('canvas'); t.width = W; t.height = H;
  t.getContext('2d').putImageData(new ImageData(mapPixels(bytes), W, H), 0, 0);
  const g = cv.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(t, 0, 0, W * k, H * k);
  g.fillStyle = '#fff8';
  for (let x = TILE; x < W; x += TILE) g.fillRect(x * k - 1, 0, 2, H * k);
  for (let y = TILE; y < H; y += TILE) g.fillRect(0, y * k - 1, W * k, 2);
  $('mapHow').innerHTML = mapInfo(m).steps.map(s => `<li>${esc(s)}</li>`).join('');
  if (probe) window.__map = bytes; // proof probe hook
}
$('dlMap').addEventListener('click', async () => {
  if (S.m && S.mode === 'map') saveFile(await mapDatapack(S.m), mapInfo(S.m).file);
});
syncModes();
// ---------- end w10-modes ----------

labels();

// ---------- w5c: top switch (photo / song), export sheet, action bar ----------
// Song mode shows the note-block machine in the main view: photo builds wait (rebuild() returns, replies are
// dropped), the layer cut is lifted, and the photo-only actions (share) are hidden; leaving rebuilds the photo.
async function setTop(v) {
  const song = v === 'song';
  document.querySelector(`[name=topMode][value=${v}]`).checked = true;
  if (song === !!S.song) return;
  strip.select(song ? 'song' : S.exampleId);
  if (song && live.on) await liveApi.stop();
  S.song = song;
  $('photoPanel').hidden = $('photoBelow').hidden = song;
  $('songPanel').hidden = $('songBelow').hidden = !song;
  $('shareBtn').hidden = song; $('hearBtn').hidden = !song; document.body.classList.toggle('song', song);
  if (song) { S.photoStatus = $('status').textContent; S.photoStats = $('stats').textContent; status('Tap ▶ Hear it, then “Get it into Minecraft”. In the game, press the button on the front of the machine.'); }
  else if (S.photoStatus) status(S.photoStatus);
  view.resetFraming();
  const api = await songReady();
  if (S.song !== song) return; // switched again meanwhile
  if (song) { view.setLayer(Infinity); api.activate(); }
  else { api.deactivate(); if (S.stale || !S.m) { S.stale = false; rebuild(); } else { view.setModel(S.m, S.mesh); $('stats').textContent = S.photoStats; } view.setLayer(S.layer); } // nothing changed meanwhile: show the last build again
}
for (const r of document.querySelectorAll('[name=topMode]')) r.addEventListener('change', () => setTop(r.value));
const sheet = $('sheet');
function openSheet(show) {
  sheet.dataset.show = show;
  $('sheetH').textContent = show === 'share' ? 'Share your build' : 'Get it into Minecraft';
  if (!sheet.open) sheet.showModal();
  sheet.querySelector('.sheet-body').scrollTop = 0;
}
$('getIt').addEventListener('click', () => openSheet(S.song ? 'song' : 'game'));
$('shareBtn').addEventListener('click', () => {
  openSheet('share');
  const go = $('shareGo');
  if (!go.disabled && sheet.querySelector('#shareOut').style.display === 'none') go.click(); // one tap: the clip starts at once
});
$('sheetX').addEventListener('click', () => sheet.close());
$('hearBtn').addEventListener('click', () => $($('songStop').disabled ? 'songPlay' : 'songStop').click());
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); }); // a tap on the backdrop closes it
$('guideRow').addEventListener('click', e => { if (e.target.closest('#dlGuide')) sheet.close(); }, true); // the guide opens its own full-page view
$('slot-export').prepend($('dlMap'), $('mapHow')); // map art: the grid-snapping datapack leads the sheet. w17: inside #slot-export, so the live mirror's lock covers it

// ---------- W6: gallery boot + depth-model load policy ----------
// First paint shows a prebaked example (photo + stored model depth, no model download).
// The model then loads lazily: idle preload after the first build is drawn on desktop;
// on phones and Save-Data / slow connections only when the visitor picks their own photo.
const net = navigator.connection || {};
const lazyOnly = !!(net.saveData || /2g|3g/.test(net.effectiveType || '') || navigator.userAgentData?.mobile || matchMedia('(pointer: coarse)').matches);
let framed; const firstFrame = new Promise(r => { framed = r; });
function firstBuild() {
  performance.mark('blockshot:first-build');
  const off = view.onFrame(() => {
    off(); framed();
    performance.mark('blockshot:first-frame');
    performance.mark('blockshot:model-policy', { detail: lazyOnly ? 'on-demand' : 'idle' });
    if (!net.saveData) (window.requestIdleCallback || setTimeout)(songReady, { timeout: 3000 }); // w5c: song mode's code when idle after first paint (else on first switch)
    if (!lazyOnly) depthModel.preloadWhenIdle();
  });
}
function applyExample(item) { // the example's sliders and Build-as mode
  const s = item.settings;
  $('w').value = s.w; $('d').value = s.d; $('c').value = s.c; $('t').value = s.t; $('solid').checked = s.solid;
  setMode(item.mode || (item.mask ? 'statue' : 'relief')); S.exampleMode = true;
}
// W16: the first example's prebaked first build (gallery.firstJob) goes to the worker before the 3D view starts, so it
// builds meanwhile. Its photo, depth and mask load after the first frame (showExample with job).
function sendJob(item, job) {
  S.cut = { on: true, ver: ++cutVer }; // stands in for the baked cutout until it loads (S.img stays null: no rebuild yet)
  applyExample(item);
  validFrom = jobs + 1; S.missed = false;
  send(job.rgba, job.w, job.h, { data: job.depth, w: job.w, h: job.h, ver: 'job' });
}
// job: the item's first build was already sent by sendJob. A change made before its photo is in (slider, mode)
// is built once it is (rebuild sets S.missed).
async function showExample(item, job) {
  const pick = ++picked; // newest pick wins: also cancels a photo still loading
  let mine = job ? ++S.busy : 0; // w17: a picked example takes over only once it is in, so a failed load leaves an own photo's jobs
  if (live.on) await liveApi.stop();
  const prevId = S.exampleId;
  S.exampleId = item.id; strip.select(item.id); setTop('photo');
  const shown = () => {
    S.title = item.title; // w11-museum: sign title
    document.body.classList.add('on-example'); // an example on show: "Your own photo" is the orange action
    if ($('shareWhat')) $('shareWhat').value = item.what || '';
    $('thumb').removeAttribute('src');
    status('Drag to spin it. Tap “Your own photo” to make one of yours.'); prog(0);
  };
  if (job) { shown(); await Promise.race([firstFrame, new Promise(r => setTimeout(r, 5000))]); } // the timeout: a failed job still loads the photo
  try {
    const { img, url, depth, mask } = await gallery.load(item);
    if (pick !== picked || (job && mine !== S.busy)) return;
    if (!job) { mine = ++S.busy; applyExample(item); }
    if (S.url && S.url.startsWith('blob:')) URL.revokeObjectURL(S.url);
    S.img = img; S.url = url; S.depth = { ...depth, ver: mine }; S.noDepth = false; S.cut = null; // the own photo's cutout is gone
    if (!job) { view.resetFraming(); share.setReady(false); }
    if (mask) { // a baked cutout: the example opens as a statue at once (no cutout model)
      const cut = cutout.cutImage(img, mask), ver = ++cutVer;
      S.cut = { mask, on: true, img: cut.canvas, depth: cutout.cropDepth(S.depth, cut.box, S.depth.ver + '/' + ver), ver };
    }
    showCut();
    if (job && S.m && !S.missed) return share.setReady(true); // the prebaked build is on show and nothing changed
    if (!job) { shown(); validFrom = jobs + 1; }
    rebuild();
  } catch (e) {
    console.error(e);
    if (pick !== picked) return;
    if (!S.img) return useImage(starter());
    S.exampleId = prevId; strip.select(prevId); // w17: back to what is on show, with a message
    status("Couldn't load that example. Check your connection and tap it again.");
  }
}
const strip = gallery.mount($('view'), { onPick: showExample, onOwn: () => $('file').click(),
  onSong: () => { strip.select('song'); setTop('song'); } });
// Opening the photo picker is a strong hint: start the model download then (not on Save-Data).
$('file').addEventListener('click', () => { if (!net.saveData) depthModel.ensure().catch(() => {}); });
if (firstJob) sendJob(gallery.ITEMS[0], firstJob);
// W16: the 3D view starts last. WebGL start-up is the longest step before the first frame, and the worker builds the
// first example meanwhile. Nothing above calls into view or share while the module runs (only from events, later).
view = createView($('view'));
share = mountShare($('slot-share'), { view, get: () => ({ img: S.img, model: S.m }) }); // setReady: off until the build has depth
if (probe) window.__bs = { view, S }; // proof probe hook
showExample(gallery.ITEMS[0], firstJob); // firstJob null (no file, or it doesn't match the item) = the normal load
