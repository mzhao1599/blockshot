// Share lane: one tap turns the build into a vertical clip (photo -> build rising layer by
// layer -> gentle swing -> end card with the URL) plus before/after PNG cards.
// MP4 (H.264) via WebCodecs + mp4-muxer; MediaRecorder (MP4 or WebM) where WebCodecs/H.264 is missing.
// mp4-muxer is MIT (deprecated in favour of Mediabunny, MPL-2.0); the pinned build is small,
// stable and does all we need, and MIT keeps the licence story simple.
import { SITE_URL } from './config.js';
import { lock } from './lock.js';

const MUXER = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.mjs';
const ZOOM = 1.25, FPS = 30, INTRO = 1, RISE = 4, SWING = 3.5, END = 1; // seconds
const SECONDS = INTRO + RISE + SWING + END, SWING_AT = INTRO + RISE, END_AT = SWING_AT + SWING;
const SKY = '#8fd0ff', INK = '#10202c', GRASS = '#4f9a2a', DIRT = '#7a5232', ACC = '#ff7a1a';
const LINK = 'https://' + SITE_URL;
const PIX = '"Pixelify Sans", Inter, sans-serif', SANS = 'Inter, system-ui, sans-serif';

const clamp = x => Math.max(0, Math.min(1, x));
const ease = x => (x = clamp(x), x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const lerp = (a, b, k) => a + (b - a) * k;
// yield to the page without timer clamping (background tabs clamp setTimeout to ~1 s). Not
// scheduler.yield: its continuations outrank other tasks, so a wait loop on it starves the encoder.
const yieldTask = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });

// Camera per frame (view.capture path): straight-on while rising (matches the photo), then a ±35° swing.
function shot(k, i) {
  const t = i / FPS;
  if (t < INTRO) return { angle: -0.12, layer: 0, zoom: ZOOM };
  if (t < SWING_AT) { const k = ease((t - INTRO) / RISE); return { angle: lerp(-0.12, 0, k), layer: k, zoom: ZOOM }; }
  return { angle: (35 * Math.PI / 180) * Math.sin(2 * Math.PI * ease((t - SWING_AT) / SWING)), layer: 1, zoom: ZOOM };
}

function rrect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function fit(iw, ih, w, h) { const k = Math.min(w / iw, h / ih); return [iw * k, ih * k]; }
function text(g, s, x, y, font, color, align = 'center') { g.font = font; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(s, x, y); }
// a title font at size px, shrunk until the line fits maxW
function titleFont(g, s, px, maxW) { g.font = `700 ${px}px ${PIX}`; return `700 ${Math.min(px, px * maxW / g.measureText(s).width)}px ${PIX}`; }
function pill(g, s, cx, cy, font, bg, fg, padX, h) {
  g.font = font; const w = g.measureText(s).width + padX * 2;
  rrect(g, cx - w / 2, cy - h / 2, w, h, h / 2); g.fillStyle = bg; g.fill();
  text(g, s, cx, cy, font, fg);
}
function ground(g, W, H, top) { // the header's grass + dirt strip
  g.fillStyle = DIRT; g.fillRect(0, top, W, H - top);
  g.fillStyle = GRASS; g.fillRect(0, top, W, (H - top) * 0.55);
}
function framedPhoto(g, img, x, y, w, h, border) {
  g.save(); g.shadowColor = '#0004'; g.shadowBlur = border * 2; g.shadowOffsetY = border / 2;
  rrect(g, x - border, y - border, w + border * 2, h + border * 2, border * 1.6); g.fillStyle = '#fff'; g.fill();
  g.restore();
  g.save(); rrect(g, x, y, w, h, border); g.clip(); g.drawImage(img, x, y, w, h); g.restore();
}

// Blocks placed after each layer (for the counter that ticks up as the build rises).
function cumulative(m) {
  const cum = new Uint32Array(m.sy + 1), per = m.sx * m.sz;
  for (let y = 0; y < m.sy; y++) {
    let c = 0; for (let p = y * per, e = p + per; p < e; p++) if (m.grid[p] >= 0) c++;
    cum[y + 1] = cum[y] + c;
  }
  return cum;
}

// Draws one video frame: the 3D render full-bleed, then photo, title, counter, tag, end card.
function clipPainter(W, H, img, m, title) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), s = W / 1080, cum = cumulative(m);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const [bw, bh] = fit(iw, ih, 0.8 * W, 0.8 * H); // about where the straight-on build lands
  const [sw, sh] = fit(iw, ih, 320 * s, 320 * s);
  return { canvas: c, paint(gl, i) {
    const t = i / FPS;
    g.drawImage(gl, 0, 0, W, H);
    // the photo: full size, then it shrinks into a tilted "before" snapshot as the build rises out of it
    const k = ease((t - INTRO) / 0.8);
    const w = lerp(bw, sw, k), h = lerp(bh, sh, k);
    const cx = lerp(W / 2, 48 * s + sw / 2, k), cy = lerp(H / 2, 250 * s + sh / 2, k);
    g.save(); g.translate(cx, cy); g.rotate(-0.07 * k);
    framedPhoto(g, img, -w / 2, -h / 2, w, h, lerp(10, 8, k) * s);
    g.restore();
    text(g, title, W / 2, 150 * s, titleFont(g, title, 80 * s, W - 96 * s), INK);
    if (t >= INTRO) {
      const sh2 = shot(0, i), layers = sh2.layer <= 0 ? 0 : Math.max(1, Math.ceil(m.sy * Math.min(1, sh2.layer)));
      pill(g, `${cum[layers].toLocaleString()} blocks`, W / 2, 1540 * s, `600 ${60 * s}px ${SANS}`, '#ffffffd9', INK, 36 * s, 104 * s); // Inter: Pixelify's 5 reads as S
    }
    pill(g, `made with ${SITE_URL}`, W / 2, 1800 * s, `600 ${36 * s}px ${SANS}`, '#10202cb3', '#fff', 30 * s, 72 * s);
    const a = clamp((t - END_AT) / 0.3);
    if (a > 0) {
      g.save(); g.globalAlpha = a;
      g.fillStyle = SKY; g.fillRect(0, 0, W, H);
      ground(g, W, H, H - 150 * s);
      text(g, 'Blockshot', W / 2, 780 * s, `700 ${150 * s}px ${PIX}`, INK);
      text(g, 'Turn any photo into a Minecraft build', W / 2, 900 * s, `600 ${44 * s}px ${SANS}`, INK);
      pill(g, SITE_URL, W / 2, 1040 * s, `600 ${56 * s}px ${SANS}`, ACC, '#1b0d00', 44 * s, 100 * s);
      g.restore();
    }
  } };
}

// ---------- encoders ----------
async function pickH264(W, H) {
  if (!globalThis.VideoEncoder) return null;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
    const cfg = { codec, width: W, height: H, framerate: FPS, bitrate: W >= 1080 ? 8e6 : 4e6, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch {}
  }
  return null;
}

async function mp4(view, cfg, painter, onProgress) {
  const { Muxer, ArrayBufferTarget } = await import(MUXER);
  const muxer = new Muxer({ target: new ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    video: { codec: 'avc', width: cfg.width, height: cfg.height, frameRate: FPS } });
  let err = null, wake = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { err = e; wake?.(); } });
  // wait until the queue drops (dequeue event; polling where it is missing) or the encoder fails
  const drained = () => new Promise(r => {
    wake = r;
    if ('ondequeue' in enc) enc.addEventListener('dequeue', r, { once: true }); else yieldTask().then(r);
  });
  try {
    enc.configure(cfg);
    await view.capture({ width: cfg.width, height: cfg.height, fps: FPS, seconds: SECONDS, background: SKY, path: shot,
      onFrame: async (gl, i, n) => {
        painter.paint(gl, i);
        const f = new VideoFrame(painter.canvas, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
        enc.encode(f, { keyFrame: i % FPS === 0 }); f.close();
        while (enc.encodeQueueSize > 4 && !err) await drained();
        if (err) throw err;
        onProgress((i + 1) / n);
        await yieldTask();
      } });
    await enc.flush();
    if (err) throw err;
  } finally { if (enc.state !== 'closed') enc.close(); } // also on failure, before the 720 retry
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

// Real-time fallback: MediaRecorder records the composited canvas, paced to wall-clock frames.
async function recorded(view, W, H, painter, onProgress) {
  const type = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(t => MediaRecorder.isTypeSupported(t));
  const stream = painter.canvas.captureStream(0), track = stream.getVideoTracks()[0];
  // requestFrame lives on the track (Chrome) or, in some browsers, the stream (Firefox: unverified)
  const push = track.requestFrame ? () => track.requestFrame() : stream.requestFrame ? () => stream.requestFrame() : () => {};
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: W >= 1080 ? 8e6 : 4e6 }), parts = [];
  rec.ondataavailable = e => e.data.size && parts.push(e.data);
  const done = new Promise(r => { rec.onstop = r; });
  rec.start();
  const t0 = performance.now();
  try {
    await view.capture({ width: W, height: H, fps: FPS, seconds: SECONDS, background: SKY, path: shot,
      onFrame: async (gl, i, n) => {
        painter.paint(gl, i); push();
        onProgress((i + 1) / n);
        const wait = t0 + (i + 1) * 1000 / FPS - performance.now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
      } });
  } finally { rec.stop(); await done; track.stop(); }
  return new Blob(parts, { type: rec.mimeType || type });
}

// MP4 at 1080x1920 (720x1280 on weak devices or if 1080 fails), else MediaRecorder.
async function makeClip(view, img, m, title, onProgress) {
  const weak = navigator.deviceMemory && navigator.deviceMemory < 4;
  const sizes = weak ? [[720, 1280]] : [[1080, 1920], [720, 1280]];
  for (const [W, H] of sizes) {
    const cfg = await pickH264(W, H);
    if (!cfg) continue;
    try { return await mp4(view, cfg, clipPainter(W, H, img, m, title), onProgress); }
    catch (e) { console.warn('share: H.264 encode failed at', W, e); }
  }
  if (!globalThis.MediaRecorder) throw new Error('This browser cannot record video.');
  const [W, H] = sizes.at(-1);
  return recorded(view, W, H, clipPainter(W, H, img, m, title), onProgress);
}

// ---------- cards ----------
async function buildStill(view, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  await view.capture({ width: w, height: h, fps: 1, seconds: 1, background: SKY,
    path: () => ({ angle: 0.38, layer: 1, zoom: ZOOM }), onFrame: gl => c.getContext('2d').drawImage(gl, 0, 0) });
  return c;
}

async function card(view, img, m, title, W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), wide = W > H, pad = wide ? 40 : 60, gap = wide ? 40 : 30;
  const top = wide ? 110 : 180, foot = wide ? 92 : 150, strip = wide ? 22 : 30;
  const tw = wide ? (W - pad * 2 - gap) / 2 : W - pad * 2, th = wide ? H - top - foot - strip : (H - top - foot - strip - gap) / 2;
  const [bx, by] = wide ? [pad + tw + gap, top] : [pad, top + th + gap];
  g.fillStyle = SKY; g.fillRect(0, 0, W, H);
  ground(g, W, H, H - strip);
  text(g, title, W / 2, top / 2 + 6, titleFont(g, title, wide ? 54 : 72, W - pad * 2), INK);
  // photo tile (left / top), whole photo on white
  rrect(g, pad, top, tw, th, 16); g.fillStyle = '#fff'; g.fill();
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, [pw, ph] = fit(iw, ih, tw - 16, th - 16);
  g.save(); rrect(g, pad, top, tw, th, 16); g.clip(); g.drawImage(img, pad + (tw - pw) / 2, top + (th - ph) / 2, pw, ph); g.restore();
  // build tile (right / bottom)
  const still = await buildStill(view, Math.round(tw), Math.round(th));
  g.save(); rrect(g, bx, by, tw, th, 16); g.clip(); g.drawImage(still, bx, by, tw, th); g.restore();
  g.lineWidth = 4; g.strokeStyle = '#fff'; rrect(g, bx, by, tw, th, 16); g.stroke();
  const chip = (s, x, y) => pill(g, s, x, y, `600 ${wide ? 22 : 30}px ${SANS}`, '#10202cb3', '#fff', 16, wide ? 40 : 52);
  chip('Photo', pad + 70, top + 36); chip('Minecraft', bx + 92, by + 36);
  const fy = H - strip - foot / 2;
  text(g, `${m.total.toLocaleString()} blocks · ${m.sx}×${m.sy}×${m.sz}`, pad, fy, `600 ${wide ? 28 : 36}px ${SANS}`, INK, 'left');
  g.font = `600 ${wide ? 30 : 38}px ${SANS}`;
  const uw = g.measureText(SITE_URL).width + (wide ? 48 : 60);
  pill(g, SITE_URL, W - pad - uw / 2, fy, g.font, ACC, '#1b0d00', wide ? 24 : 30, wide ? 54 : 70);
  return c;
}

// ---------- UI ----------
function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// Returns { setReady(ok) }: share stays off until the build on show has depth (else the clip is flat).
export function mountShare(slot, { view, get }) {
  const box = document.createElement('div');
  box.style.cssText = 'display:flex;flex-direction:column;gap:10px';
  box.innerHTML = `
    <label>What is it? <span>for the title</span>
      <input id="shareWhat" maxlength="24" placeholder="dog, house, me…" autocomplete="off"
        style="font:inherit;font-size:16px;font-weight:400;min-height:44px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:0 12px;width:100%;margin-top:4px"></label>
    <button class="go" id="shareGo">Share my build</button>
    <div id="shareMsg" style="font-size:14px;color:var(--mute)" aria-live="polite"></div>
    <div class="bar" hidden><i></i></div>
    <div id="shareOut" style="display:none;flex-direction:column;gap:8px">
      <video playsinline muted loop autoplay style="width:100%;max-height:360px;border-radius:10px;background:${SKY}"></video>
      <div class="row"><button class="go" data-f="0"></button></div>
      <div class="row"><button data-f="1"></button><button data-f="2"></button></div>
      <button id="shareCopy">Copy link</button>
    </div>`;
  slot.append(box);
  const q = s => box.querySelector(s), msg = t => { q('#shareMsg').textContent = t; };
  const bar = q('.bar'), fill = q('.bar i'), out = q('#shareOut'), go = q('#shareGo');
  let files = [], busy = false;

  go.addEventListener('click', async () => {
    const { img, model: m } = get();
    if (busy || !m || !img) return;
    busy = true; lock(go, 'busy'); out.style.display = 'none'; bar.hidden = false; box.dataset.state = 'busy';
    const what = q('#shareWhat').value.trim(), title = `My ${what || 'build'} in Minecraft`;
    const t0 = performance.now();
    try {
      await Promise.all(['700 80px "Pixelify Sans"', '600 40px Inter'].map(f => document.fonts.load(f)));
      // one hold over clip and cards, so a slider move or new photo meanwhile can't mix two builds
      const [clip, wideC, tallC] = await view.hold(async () => {
        const c0 = performance.now();
        const clip = await makeClip(view, img, m, title, f => { fill.style.width = (f * 92).toFixed(1) + '%'; msg(`Making your clip… ${Math.round(f * 100)}%`); });
        performance.measure('blockshot:clip', { start: c0, detail: { type: clip.type, bytes: clip.size } });
        msg('Making your cards…');
        return [clip, await card(view, img, m, title, 1200, 630), await card(view, img, m, title, 1080, 1350)];
      });
      fill.style.width = '96%';
      // PNG encoding is most of the card time: run both at once, after the build is released
      const [wideCard, tallCard] = await Promise.all([wideC, tallC].map(c => new Promise(r => c.toBlob(r, 'image/png'))));
      fill.style.width = '100%';
      const type = clip.type.split(';')[0], ext = type === 'video/mp4' ? 'mp4' : 'webm'; // share sheets match bare types
      files = [new File([clip], `blockshot-build.${ext}`, { type }),
        new File([wideCard], 'blockshot-card-wide.png', { type: 'image/png' }),
        new File([tallCard], 'blockshot-card-tall.png', { type: 'image/png' })];
      const v = q('video'); if (v.src) URL.revokeObjectURL(v.src); v.src = URL.createObjectURL(clip);
      const canShare = f => !!navigator.canShare?.({ files: [f] });
      const verb = f => canShare(f) ? 'Share' : 'Download';
      q('[data-f="0"]').textContent = `${verb(files[0])} video`;
      q('[data-f="1"]').textContent = `${verb(files[1])} wide card`;
      q('[data-f="2"]').textContent = `${verb(files[2])} tall card`;
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      performance.measure('blockshot:share', { start: t0, detail: { type: clip.type, bytes: clip.size } });
      msg(`Ready in ${secs} s: ${SECONDS} s ${ext.toUpperCase()} clip (${(clip.size / 1e6).toFixed(1)} MB) and two cards. Post it and tag the link.`);
      out.style.display = 'flex'; box.dataset.state = 'ready';
    } catch (e) {
      console.error(e); msg('Could not make the clip here: ' + (e.message || e)); box.dataset.state = 'error';
    } finally { busy = false; lock(go, 'busy', false); bar.hidden = true; fill.style.width = '0'; }
  });

  // navigator.share needs a fresh tap, so sharing is its own button after the clip is made
  out.addEventListener('click', async e => {
    const f = files[e.target.dataset?.f];
    if (!f) return;
    if (navigator.canShare?.({ files: [f] })) {
      try { await navigator.share({ files: [f], title: 'My Minecraft build', text: `Turned my photo into a Minecraft build: ${LINK}` }); }
      catch (err) { if (err.name !== 'AbortError') download(f); }
    } else download(f);
  });
  q('#shareCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(LINK); msg('Link copied: ' + LINK); }
    catch { msg('Copy this link: ' + LINK); }
  });
  const WAIT = 'Share turns on when the 3D depth is ready.';
  lock(go, 'depth');
  return {
    setReady(ok) {
      lock(go, 'depth', !ok);
      const now = q('#shareMsg').textContent;
      if (!busy && (ok ? now === WAIT : !now)) msg(ok ? '' : WAIT);
    },
  };
}
