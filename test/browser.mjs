// Headless-Chrome harness for the front page (no npm deps: Chrome DevTools Protocol over Node's WebSocket).
//   node test/browser.mjs timing|warm <url> [runs]     first-paint marks (cache off | after one priming load, then about:blank), 375x812 phone + 1280x800 desktop
//   PHOTO=<jpg> node test/browser.mjs shots <url> <outdir>   screenshots of the proof states at both sizes (PHOTO: own-photo build)
//   node test/browser.mjs og <url> <out.png>            1200x630 social card from a real build render (our own renderer)
//   node test/browser.mjs songthumb <url> <out.webp>    gallery thumbnail of the example song machine
//   node test/browser.mjs model <url?probe> <out.json>   dump the model on show (for guide page counts)
//   node test/browser.mjs masks <url> <dir>              bake gallery/<id>-mask.png with the app's cutout model
//   node test/browser.mjs job <url> <out.bin>            bake gallery/<first id>-job.bin (the first example's first build input)
// Downloads are intercepted in the page (URL.createObjectURL + <a>.click wrapped), so nothing lands on disk.
// CHROME=<path> overrides the browser. Each run uses a fresh profile in the OS temp dir.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobHash } from './job.mjs';
import { ITEMS, JOB_HEAD } from '../gallery.js';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch() {
  const dir = mkdtempSync(join(tmpdir(), 'bs-cdp-'));
  const port = 9300 + Math.floor(Math.random() * 500);
  const p = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run',
    '--no-default-browser-check', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required',
    '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 100 && !ws; i++) {
    await sleep(100);
    try { const t = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const pg = t.find(x => x.type === 'page'); if (pg) ws = pg.webSocketDebuggerUrl; } catch {}
  }
  if (!ws) throw new Error('chrome did not start');
  const sock = new WebSocket(ws);
  await new Promise((ok, no) => { sock.onopen = ok; sock.onerror = no; });
  let id = 0; const wait = new Map(), on = new Map();
  sock.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const [ok, no] = wait.get(m.id); wait.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result); }
    else if (m.method && on.has(m.method)) for (const f of on.get(m.method)) f(m.params);
  };
  const send = (method, params = {}) => new Promise((ok, no) => { const i = ++id; wait.set(i, [ok, no]); sock.send(JSON.stringify({ id: i, method, params })); });
  const close = async () => { await Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]); p.kill(); sock.close(); await sleep(300); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} };
  const once = method => new Promise(r => { const s = on.get(method) || new Set(); on.set(method, s); const f = x => { s.delete(f); r(x); }; s.add(f); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  return { send, close, once };
}

const INTERCEPT = `(() => { // downloads never complete; the last saved blob is kept for the harness
  const keep = window.__saved = [];
  const make = URL.createObjectURL.bind(URL);
  URL.createObjectURL = o => { const u = make(o); if (o instanceof Blob) keep.push({ u, blob: o }); return u; };
  HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__lastDownload = this.download; return; } return HTMLElement.prototype.click.call(this); };
  window.__lt = []; try { new PerformanceObserver(l => window.__lt.push(...l.getEntries().map(e => [Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true }); } catch {}
  window.print = () => { window.__printed = (window.__printed || 0) + 1; };
  const post = Worker.prototype.postMessage; window.__jobs = []; // build jobs sent to the pipeline worker (the job bake reads them)
  Worker.prototype.postMessage = function (m, t) { if (m && m.rgba) window.__jobs.push(m); return post.call(this, m, t); };
})()`;

async function page(c, url, { w, h, mobile }) {
  await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (mobile) await c.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' });
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: INTERCEPT });
  const loaded = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url });
  await loaded;
}
const ev = async (c, expr) => {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const until = async (c, expr, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(c, expr)) return true; await sleep(100); } throw new Error('timeout: ' + expr); };
const shot = async (c, file, full = false) => {
  // full page: grow the emulated window to the page height for the capture (captureBeyondViewport repeats the
  // viewport at the bottom under mobile emulation); vh-sized boxes such as the 3D view hit their caps meanwhile
  let m = null;
  if (full) {
    m = await ev(c, `scrollTo(0, 0), ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, full: document.documentElement.scrollHeight })`);
    await c.send('Emulation.setDeviceMetricsOverride', { width: m.w, height: m.full, deviceScaleFactor: m.dpr, mobile: m.dpr > 1 });
    await sleep(600);
  }
  const r = await c.send('Page.captureScreenshot', { format: 'png' });
  if (m) await c.send('Emulation.setDeviceMetricsOverride', { width: m.w, height: m.h, deviceScaleFactor: m.dpr, mobile: m.dpr > 1 });
  writeFileSync(file, Buffer.from(r.data, 'base64')); console.log('saved', file);
};
const SIZES = { phone: { w: 375, h: 812, mobile: true }, desktop: { w: 1280, h: 800, mobile: false } };

async function timing(url, runs = 5, warm = false) { // warm: one priming load, then the measured load with the HTTP cache on
  const out = { warm };
  for (const [name, size] of Object.entries(SIZES)) {
    out[name] = [];
    for (let i = 0; i < runs; i++) {
      const c = await launch();
      try {
        await c.send('Network.setCacheDisabled', { cacheDisabled: !warm });
        // warm: the priming page is left first, so its teardown (worker, WebGL, late work) is not timed as the next load
        if (warm) { await page(c, url, size); await until(c, ready); await c.send('Page.navigate', { url: 'about:blank' }); await sleep(300); }
        await page(c, url, size);
        await until(c, `performance.getEntriesByName('blockshot:first-frame').length > 0`);
        out[name].push(await ev(c, `(() => { const g = n => Math.round(performance.getEntriesByName(n)[0]?.startTime ?? -1);
          return { port: location.port, fcp: g('first-contentful-paint'), firstBuild: g('blockshot:first-build'), firstFrame: g('blockshot:first-frame'), inner: innerWidth, build: performance.getEntriesByName('blockshot:build')[0]?.detail, buildStart: Math.round(performance.getEntriesByName('blockshot:build')[0]?.startTime ?? -1), ...(${!!process.env.RES} && { res: performance.getEntriesByType('resource').filter(e => e.startTime < g('first-contentful-paint')).map(e => [e.name.split('/').pop().slice(0, 40), Math.round(e.startTime), Math.round(e.responseEnd), e.renderBlockingStatus]), dcl: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd), lt: window.__lt }) }; })()`));
      } finally { await c.close(); }
    }
    const med = k => { const v = out[name].map(r => r[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
    out[name + 'Median'] = { fcp: med('fcp'), firstBuild: med('firstBuild'), firstFrame: med('firstFrame') };
  }
  console.log(JSON.stringify(out, null, 1));
}

const ready = `performance.getEntriesByName('blockshot:first-frame').length > 0`;
const settle = c => ev(c, 'new Promise(r => setTimeout(r, 1200))');

async function shots(url, dir) {
  mkdirSync(dir, { recursive: true });
  for (const [name, size] of Object.entries(SIZES)) {
    const c = await launch();
    try {
      await page(c, url, size);
      await until(c, ready); await settle(c);
      console.log(name, await ev(c, `({ port: location.port, inner: innerWidth })`));
      await shot(c, join(dir, `${name}-1-first-screen.png`));
      // after a build: the visitor's own photo (PHOTO=<jpg>) through the real file input, depth + cutout models included
      if (process.env.PHOTO) {
        await c.send('DOM.enable');
        const { root } = await c.send('DOM.getDocument'), { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' });
        await c.send('DOM.setFileInputFiles', { nodeId, files: [process.env.PHOTO] });
        await until(c, `/statue\.|whole scene\.|could not/i.test(document.getElementById('status').textContent)`, 180000); await settle(c);
        console.log(name, await ev(c, `document.getElementById('status').textContent + ' | ' + document.getElementById('stats').textContent`));
      }
      await ev(c, `document.getElementById('actions').scrollIntoView({ block: 'end' })`); await settle(c);
      await shot(c, join(dir, `${name}-2-after-build.png`));
      await ev(c, `scrollTo(0, 0)`);
      // the export sheet
      await ev(c, `document.getElementById('getIt').click()`); await settle(c);
      await shot(c, join(dir, `${name}-3-export-sheet.png`));
      await ev(c, `document.querySelector('[data-f=java]').click()`); await settle(c);
      await shot(c, join(dir, `${name}-3b-export-steps.png`));
      await ev(c, `document.getElementById('sheet').close()`);
      // song mode
      await ev(c, `document.querySelector('[name=topMode][value=song]').click()`);
      await until(c, `!!window.blockshotSong?.machine`, 20000); await settle(c);
      await shot(c, join(dir, `${name}-4-song-mode.png`));
      await ev(c, `document.getElementById('getIt').click()`); await settle(c);
      await shot(c, join(dir, `${name}-4b-song-sheet.png`));
      await ev(c, `document.getElementById('sheet').close()`);
      await ev(c, `scrollTo(0, 0)`);
      await shot(c, join(dir, `${name}-5-full-page-song.png`), true);
      await ev(c, `document.querySelector('[name=topMode][value=photo]').click()`); await settle(c);
      await shot(c, join(dir, `${name}-6-full-page-photo.png`), true);
    } finally { await c.close(); }
  }
}

// The social card: photo, build render and the promise. No URL in the pixels (the page's meta tags carry it).
async function og(url, out) {
  const c = await launch();
  try {
    await page(c, url, { w: 1280, h: 800, mobile: false });
    await until(c, ready); await until(c, '!!window.__bs.S.img'); await settle(c);
    const b64 = await ev(c, `(async () => {
      const { view, S } = window.__bs, W = 1200, H = 630, c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d');
      await document.fonts.load('700 80px "Pixelify Sans"'); await document.fonts.load('600 30px Inter');
      let still = null;
      await view.capture({ width: 760, height: 630, fps: 1, seconds: 1, background: '#8fd0ff', path: () => ({ angle: 0.42, layer: 1, zoom: 1.3 }),
        onFrame: gl => { still = document.createElement('canvas'); still.width = gl.width; still.height = gl.height; still.getContext('2d').drawImage(gl, 0, 0); } });
      g.fillStyle = '#8fd0ff'; g.fillRect(0, 0, W, H);
      g.drawImage(still, W - 760, 0);
      g.fillStyle = '#4f9a2a'; g.fillRect(0, H - 34, W, 18); g.fillStyle = '#7a5232'; g.fillRect(0, H - 16, W, 16);
      // the photo as a tilted snapshot
      const img = S.img, iw = img.naturalWidth, ih = img.naturalHeight, k = Math.min(300 / iw, 300 / ih), pw = iw * k, ph = ih * k;
      g.save(); g.translate(70 + pw / 2, 250 + ph / 2); g.rotate(-0.06);
      g.shadowColor = '#0005'; g.shadowBlur = 24; g.shadowOffsetY = 6; g.fillStyle = '#fff'; g.fillRect(-pw / 2 - 10, -ph / 2 - 10, pw + 20, ph + 20);
      g.shadowColor = 'transparent'; g.drawImage(img, -pw / 2, -ph / 2, pw, ph); g.restore();
      // arrow from photo to build
      g.fillStyle = '#ff7a1a'; g.beginPath(); g.moveTo(420, 380); g.lineTo(470, 410); g.lineTo(420, 440); g.closePath(); g.fill(); g.fillRect(380, 398, 42, 24);
      g.fillStyle = '#10202c'; g.textBaseline = 'alphabetic';
      g.font = '700 76px "Pixelify Sans", sans-serif'; g.fillText('Blockshot', 60, 110);
      g.font = '600 34px Inter, sans-serif'; g.fillText('Your photo → a Minecraft build', 62, 165);
      g.font = '400 26px Inter, sans-serif'; g.fillText('Java or Bedrock · no mods · free', 62, 207);
      return c.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(out, Buffer.from(b64, 'base64')); console.log('saved', out);
  } finally { await c.close(); }
}

// A thumbnail of the first example song's machine, rendered by the app's own view (for the gallery strip).
async function songthumb(url, out) {
  const c = await launch();
  try {
    await page(c, url, { w: 1280, h: 800, mobile: false });
    await until(c, ready); await settle(c);
    await ev(c, `document.querySelector('[name=topMode][value=song]').click()`);
    await until(c, `!!window.blockshotSong?.machine`, 20000); await settle(c);
    const b64 = await ev(c, `(async () => {
      const { view } = window.__bs; let url = null;
      await view.capture({ width: 240, height: 168, fps: 1, seconds: 1, background: '#8fd0ff', path: () => ({ angle: 0.5, layer: 1, zoom: 1.25 }),
        onFrame: gl => { url = gl.toDataURL('image/webp', 0.8); } });
      return url.split(',')[1];
    })()`);
    writeFileSync(out, Buffer.from(b64, 'base64')); console.log('saved', out);
  } finally { await c.close(); }
}

// The model on show after first paint (url should carry ?probe), as JSON with base64 grid/shape, for guide tests.
async function model(url, out) {
  const c = await launch();
  try {
    await page(c, url, { w: 1280, h: 800, mobile: false });
    await until(c, ready); await settle(c);
    const j = await ev(c, `(() => { const m = window.__bs.S.m, b64 = a => { let s = ''; const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
      return { sx: m.sx, sy: m.sy, sz: m.sz, total: m.total, grid: b64(m.grid), shape: m.shape ? b64(m.shape) : null }; })()`);
    writeFileSync(out, JSON.stringify(j)); console.log('saved', out, j.sx, j.sy, j.sz, j.total);
  } finally { await c.close(); }
}

// Bake gallery cutout masks with the app's own cutout.js on each photo + its baked depth.
// arg: output dir. TAPS: items whose subject the auto pick misses get a tap point (as a visitor would tap).
const TAPS = { trulli: [0.5, 0.62], basilica: [0.5, 0.5] };
async function masks(url, dir) {
  mkdirSync(dir, { recursive: true });
  const c = await launch();
  try {
    await page(c, url, { w: 1280, h: 800, mobile: false });
    await until(c, ready); await settle(c);
    const res = await ev(c, `(async () => {
      const cut = await import('./cutout.js'), gal = await import('./gallery.js'), taps = ${JSON.stringify(TAPS)}, out = [];
      await cut.ensure();
      for (const it of gal.ITEMS) {
        const url = new URL('gallery/' + it.id + '.webp', location.href).href, depth = await gal.decodeDepth(url.replace('.webp', '-depth.png'));
        const a = await cut.auto(url, depth);
        const r = taps[it.id] ? { ...(await cut.pick(url, ...taps[it.id], depth)), found: 'tap', score: a.score } : a;
        if (!r.mask) { out.push({ id: it.id, found: false }); continue; }
        const mc = r.mask.canvas, w = mc.width, h = mc.height, src = mc.getContext('2d').getImageData(0, 0, w, h).data;
        const g = new OffscreenCanvas(w, h), gg = g.getContext('2d'), img = gg.createImageData(w, h);
        for (let p = 0; p < w * h; p++) { const v = Math.min(255, Math.round(src[p * 4 + 3] / 17) * 17); /* 16 levels: a small file, same > 127 box */ img.data[p * 4] = img.data[p * 4 + 1] = img.data[p * 4 + 2] = v; img.data[p * 4 + 3] = 255; }
        gg.putImageData(img, 0, 0);
        const b = await g.convertToBlob({ type: 'image/png' }), buf = new Uint8Array(await b.arrayBuffer());
        let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
        out.push({ id: it.id, found: r.found, score: r.score, cov: r.cov, box: r.mask.box, w, h, png: btoa(s) });
      }
      return out;
    })()`);
    for (const r of res) {
      if (r.png) writeFileSync(join(dir, r.id + '-mask.png'), Buffer.from(r.png, 'base64'));
      delete r.png; console.log(JSON.stringify(r));
    }
  } finally { await c.close(); }
}

// Bake the first example's first build input: the job app.js sends the worker when the example is picked the normal
// way (photo + mask + depth loaded, cut out and downscaled in the page), with its depth resampled to the build size
// (what the worker does first). Checks that the prebaked first build and the normal one give the same model.
async function job(url, out) {
  const c = await launch(), item = ITEMS[0];
  try {
    await page(c, url + (url.includes('?') ? '&' : '?') + 'probe', { w: 1280, h: 800, mobile: false });
    await until(c, ready); await until(c, '!!window.__bs.S.img'); await settle(c);
    const grid = `(() => { const m = window.__bs.S.m; let h = 0; for (const a of [m.grid, m.shape || []]) for (const v of a) h = Math.imul(h ^ v, 16777619) >>> 0; return [m.sx, m.sy, m.sz, m.total, h].join(' '); })()`;
    const first = await ev(c, grid), sent = await ev(c, 'window.__jobs.length');
    // pick another example, then this one again: the normal path (no prebaked job)
    await ev(c, `document.querySelector('.gal-row button[title="${ITEMS[1].title}"]').click()`);
    await until(c, `window.__jobs.length > ${sent}`); await settle(c);
    const n = await ev(c, 'window.__jobs.length');
    await ev(c, `document.querySelector('.gal-row button[title="${item.title}"]').click()`);
    await until(c, `window.__jobs.length > ${n}`); await settle(c);
    const again = await ev(c, grid);
    const r = await ev(c, `(async () => {
      const { resample } = await import('./core.js'), j = window.__jobs.at(-1), d = j.depth;
      const depth = resample(d.data, d.w, d.h, j.w, j.h), b64 = a => { let s = ''; const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
      return { w: j.w, h: j.h, rgba: b64(j.rgba), depth: b64(depth) };
    })()`);
    if (r.w !== item.settings.w) throw new Error(`job width ${r.w} is not ${item.id} settings.w ${item.settings.w}`);
    const head = Buffer.alloc(JOB_HEAD); head.write('BSJ1', 0, 'latin1'); head.writeUInt16LE(r.w, 4); head.writeUInt16LE(r.h, 6); jobHash(item).copy(head, 8);
    writeFileSync(out, Buffer.concat([head, Buffer.from(r.rgba, 'base64'), Buffer.from(r.depth, 'base64')]));
    console.log('saved', out, `${r.w} x ${r.h}`, '| model from the file on show:', first, '| normal path:', again, first === again ? 'SAME' : 'DIFFERENT (bake again: the file was stale)');
  } finally { await c.close(); }
}

const [cmd, url, arg] = process.argv.slice(2);
const run = { timing: () => timing(url, +(arg || 5)), warm: () => timing(url, +(arg || 5), true), shots: () => shots(url, arg), og: () => og(url, arg), songthumb: () => songthumb(url, arg), model: () => model(url, arg), masks: () => masks(url, arg), job: () => job(url, arg) }[cmd];
if (!run || !url) { console.error('usage: node test/browser.mjs timing|shots|og|songthumb <url> [arg]'); process.exit(2); }
await run();
