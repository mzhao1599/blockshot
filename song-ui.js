// "Song -> note blocks" mode (W13): drop a MIDI file or an audio clip, hear a preview of what the machine will
// play, see the machine in 3D, download it for Java or Bedrock, plus a material list and a printable guide.
// Mounted by one marked hook in app.js: controls into #slot-song, the machine into the page's main 3D view
// (only while app.js has song mode on: activate/deactivate), downloads into the export sheet, the build guide
// below the app. All song logic: song.js; layout: redstone.js;
// game files: export-redstone.js. Audio transcription: Spotify Basic Pitch (Apache-2.0 code and weights),
// loaded from the CDN only when someone drops an audio file.
import { parseMidi, writeMidi, arrange, describe, EXAMPLES, INSTRUMENTS, MAX_SECONDS, TICK } from './song.js';
import { layoutMachine, materials, viewModel, machineMesh, seconds } from './redstone.js';
import { exportMachineDatapack, exportMachineMcpack, machineLitematic, machineSchem, machineInfo, machineSlug } from './export-redstone.js';
import { stacks } from './core.js';
import { saveFile } from './save.js'; // w17: one download helper

const BP = 'https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1';
const CSS = `#song{display:flex;flex-direction:column;gap:12px}
#songMsg,#song small,#songDl small,#songBelow small{color:var(--mute);font-size:14px;display:block}
#songDl .row button small{display:block;font-size:12px;font-weight:400;line-height:1.2}
#songDl .row button{min-height:52px;line-height:1.2}
#songDl details summary{cursor:pointer;font-size:14px;color:var(--mute);padding:4px 0}
#songMsg ul{margin:4px 0;padding-left:18px}
#songHow{margin:6px 0;padding-left:20px;font-size:14px}
#songMats{list-style:none;margin:0;padding:0}
#songMats li{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:10px;align-items:center;padding:5px 0;border-bottom:1px solid var(--line);font-size:15px}
#songMats i{width:22px;height:22px;border-radius:4px;display:inline-block;box-shadow:inset 0 0 0 1px #0003}
#songMats b{font-variant-numeric:tabular-nums}
#songLayers{display:flex;flex-direction:column;gap:10px}
#songLayers canvas{max-width:100%;border-radius:6px;background:var(--line);image-rendering:pixelated}
`;
const COLOR = { 'note block': '#623f2c', 'redstone repeater': '#a0a0a0', 'smooth stone': '#a0a0a0', 'oak button': '#a5864f', 'oak sign': '#a5864f',
  dirt: '#8a6346', 'oak planks': '#a5864f', pumpkin: '#c7771c', 'white wool': '#eaeded', clay: '#a1a7b4', 'gold block': '#f7d345', 'packed ice': '#8fb4fb',
  'bone block': '#e5e2d0', 'iron block': '#dddddd', 'emerald block': '#39ce63', 'hay block': '#a88d27', glowstone: '#b8976f', 'soul sand': '#544035',
  stone: '#7e7e7e', sand: '#dbcfa3', glass: '#c8e1e6' };
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// slot: controls. view: the page's 3D view (used only while active). stats: the view's caption element.
// sheet: where the downloads go. below: where the materials and build-by-hand panels go.
// Returns the test handle plus activate() (show the machine in the view; loads the first example if none yet),
// deactivate() (stop the preview; the page takes the view back) and example(id).
export function mountSong({ slot, view, stats, sheet, below }) {
  document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
  const sec = document.createElement('div');
  sec.id = 'song';
  sec.innerHTML = `<p style="margin:0">Pick a song and get a redstone note-block machine. Place it in your world with one command, press its button, and it plays the song.</p>
  <div class="row">${EXAMPLES.map(e => `<button data-ex="${e.id}" title="${esc(e.by)}" aria-pressed="false">${esc(e.title)}</button>`).join('')}</div>
  <div class="drop" id="songDrop" tabindex="0" role="button" aria-label="Choose or drop your own song (MIDI or audio)">
    <div><b>Your own song:</b> a MIDI file (.mid), or a short audio clip (mp3, wav, m4a)</div>
    <input type="file" id="songFile" accept=".mid,.midi,audio/*,audio/midi" hidden>
  </div>
  <div id="songMsg" role="status">MIDI gives exact notes. Audio is turned into notes by a small AI model in your browser (first time: about 1 MB of model plus the TensorFlow.js library).</div>
  <div class="bar"><i id="songProg"></i></div>
  <div class="row"><button class="go" id="songPlay" disabled>▶ Hear it</button><button id="songStop" disabled>■ Stop</button></div>
  <small>The preview uses simple synthesized tones, close to the note-block instruments.</small>`;
  const dl = document.createElement('div');
  dl.id = 'songDl'; dl.style.cssText = 'display:flex;flex-direction:column;gap:10px';
  dl.innerHTML = `<div class="row"><button class="go" id="songJava" disabled>Java<small>datapack, no mods</small></button><button class="go" id="songBedrock" disabled>Bedrock<small>.mcpack, phone or PC</small></button></div>
  <ol id="songHow" hidden></ol>
  <details><summary>More formats</summary><div class="row"><button id="songLit" disabled>.litematic</button><button id="songSchem" disabled>.schem</button></div></details>
  <button id="songPrint" disabled>Printable guide</button>`;
  below.innerHTML = `<div class="panel"><h2>Materials</h2><ul id="songMats"></ul></div>
<div class="panel"><h2>Build it by hand</h2><div id="songGuideInfo"><small>Pick a song first.</small></div><div id="songLayers"></div></div>`;
  slot.append(sec); sheet.append(dl);
  const $ = id => document.getElementById(id);
  const S = { m: null, a: null, title: '', ctx: null, playing: [] };
  let active = false; // the page's view shows the machine only while song mode is on
  const msg = (html, list = []) => { $('songMsg').innerHTML = esc(html) + (list.length ? `<ul>${list.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''); };
  const prog = f => { $('songProg').style.width = (f * 100).toFixed(1) + '%'; };

  // ---------- input ----------
  // w17: newest pick wins. Each pick (example, MIDI, audio) takes a number; a slow one that finishes after a later
  // pick is dropped. Audio transcriptions run one at a time (one shared model), each waiting for the last.
  let picks = 0, tx = Promise.resolve();
  async function useNotes(notes, title, mine = ++picks) {
    if (mine !== picks) return;
    stop();
    try {
      const a = arrange(notes), m = layoutMachine(a, { title });
      S.a = a; S.m = m; S.title = title;
      const notesL = describe(a);
      if (m.cut) notesL.push(`The machine had to stop after ${(m.ticks * TICK).toFixed(1)} s to stay within ${m.sx} × ${m.sz} blocks (${m.cut} later steps left out).`);
      if (m.dropped) notesL.push(`${m.dropped} notes left out where a step had no free spot.`);
      if (m.late) notesL.push(`${m.late} steps play up to ${m.lateMax * TICK} s late at row turns.`);
      msg(`"${title}": ${m.notes.length} note blocks, ${seconds(m).toFixed(1)} s, ${m.sx} × ${m.sy} × ${m.sz} blocks.`, notesL);
      show();
    } catch (e) { msg(e.message || String(e)); console.error(e); }
  }
  async function useFile(f) {
    if (!f) return;
    const mine = ++picks;
    for (const b of sec.querySelectorAll('[data-ex]')) b.setAttribute('aria-pressed', 'false');
    const title = f.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Song';
    const buf = new Uint8Array(await f.arrayBuffer());
    const isMidi = buf[0] === 0x4D && buf[1] === 0x54 && buf[2] === 0x68 && buf[3] === 0x64; // "MThd"
    if (isMidi) { try { return useNotes(parseMidi(buf).notes, title, mine); } catch (e) { return mine === picks && msg(`That MIDI file could not be read: ${e.message}`); } }
    const run = tx.then(() => mine === picks ? transcribe(f, buf, mine) : null); // the model is shared: one clip at a time
    tx = run.catch(() => {});
    try { const notes = await run; if (notes) return useNotes(notes, title, mine); }
    catch (e) { console.error(e); if (mine === picks) msg(`Could not turn that file into notes: ${e.message || e}. Try a MIDI file instead.`); }
  }
  // w17: a whole song is decoded into memory before the 90 s cut (about 23 MB a minute), so long files are refused
  // first, from the file's own length; phones get a shorter limit.
  const phone = matchMedia('(pointer: coarse)').matches, MAX_FILE_SECONDS = phone ? 240 : 900, MAX_BYTES = phone ? 30e6 : 120e6;
  const fileSeconds = f => new Promise(res => {
    const a = new Audio(), url = URL.createObjectURL(f), done = v => { URL.revokeObjectURL(url); res(v); };
    a.preload = 'metadata'; a.onloadedmetadata = () => done(a.duration); a.onerror = () => done(NaN); a.src = url;
    setTimeout(() => done(NaN), 5000);
  });
  // Audio -> notes with Basic Pitch: decode, mono 22050 Hz, at most MAX_SECONDS
  async function transcribe(f, buf, mine) {
    const say = (t, p) => { if (mine === picks) { msg(t); if (p != null) prog(p); } }; // a dropped pick says nothing
    if (buf.length > MAX_BYTES) throw new Error(`the file is too big (${Math.round(buf.length / 1e6)} MB). Use a clip under ${MAX_BYTES / 1e6} MB`);
    const dur = await fileSeconds(f);
    if (dur > MAX_FILE_SECONDS) throw new Error(`the song is ${Math.round(dur / 60)} minutes long. Use a clip under ${MAX_FILE_SECONDS / 60} minutes (only the first ${MAX_SECONDS} s is used)`);
    say('Reading the audio…', 0.02);
    const ac = new AudioContext();
    let audio;
    try { audio = await ac.decodeAudioData(buf.buffer); } catch { throw new Error('this browser cannot decode that audio file'); } finally { ac.close(); }
    const len = Math.min(audio.duration, MAX_SECONDS), off = new OfflineAudioContext(1, Math.ceil(len * 22050), 22050);
    const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
    const mono = (await off.startRendering()).getChannelData(0);
    if (mine !== picks) return null;
    say('Loading the note-finding model (Basic Pitch, about 1 MB, plus TensorFlow.js)…', 0.08);
    const BPm = await import(/* webpackIgnore: true */ `${BP}/+esm`);
    const bp = S.bp ??= new BPm.BasicPitch(`${BP}/model/model.json`); // the model loads once per page
    const frames = [], onsets = [], contours = [];
    say(`Listening for notes in ${len.toFixed(0)} s of audio…`);
    await bp.evaluateModel(mono, (f, o, c) => { for (const r of f) frames.push(r); for (const r of o) onsets.push(r); for (const r of c) contours.push(r); }, p => { if (mine === picks) prog(0.1 + 0.85 * p); });
    if (phone) { S.bp = null; bp.model?.then?.(m => m.dispose?.()).catch(() => {}); } // w17: phones free the model's memory (it reloads from cache)
    const ev = BPm.noteFramesToTime(BPm.addPitchBendsToNoteEvents(contours, BPm.outputToNotesPoly(frames, onsets, 0.5, 0.3, 5)));
    if (mine === picks) prog(1);
    if (!ev.length) throw new Error('no notes found in the audio');
    return ev.map(n => ({ t: n.startTimeSeconds, dur: n.durationSeconds, pitch: n.pitchMidi, vel: Math.max(1, Math.min(127, Math.round(n.amplitude * 127))), ch: 0, prog: 0, track: 0 }));
  }
  const drop = $('songDrop'), file = $('songFile');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', () => { useFile(file.files[0]); file.value = ''; }); // w17: reset, so the same file again still fires
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); /* not also a photo drop */ drop.classList.remove('over'); useFile(e.dataTransfer.files[0]); });
  const exNotes = new Map(), exampleNotes = ex => exNotes.get(ex.id) ?? exNotes.set(ex.id, parseMidi(writeMidi(ex.song)).notes).get(ex.id); // parsed once
  function example(id = EXAMPLES[0].id) {
    const ex = EXAMPLES.find(e => e.id === id);
    for (const b of sec.querySelectorAll('[data-ex]')) b.setAttribute('aria-pressed', String(b.dataset.ex === id));
    return useNotes(exampleNotes(ex), ex.title);
  }
  sec.querySelectorAll('[data-ex]').forEach(b => b.addEventListener('click', () => example(b.dataset.ex)));

  // ---------- show ----------
  function draw() { // the machine into the shared view
    const m = S.m;
    view.resetFraming(); view.setModel(viewModel(m), machineMesh(m)); view.setLayer(Infinity);
    stats.textContent = `${S.title} · ${m.notes.length} note blocks · ${seconds(m).toFixed(1)} s · ${m.sx} × ${m.sy} × ${m.sz}`;
  }
  function show() {
    const m = S.m;
    if (active) draw();
    for (const id of ['songPlay', 'songJava', 'songBedrock', 'songLit', 'songSchem', 'songPrint']) $(id).disabled = false;
    $('songHow').hidden = true;
    const mats = materials(m);
    $('songMats').innerHTML = mats.map(([it, k]) => `<li><i style="background:${COLOR[it] ?? '#888'}"></i><span>${esc(it)}</span><b>${k} <small>${stacks(k)}</small></b></li>`).join('')
      + `<li><i style="background:#b61a05"></i><span>to craft them: redstone dust ${3 * (mats.find(r => r[0] === 'redstone repeater')?.[1] ?? 0) + (mats.find(r => r[0] === 'note block')?.[1] ?? 0)}<small>3 per repeater (1, plus 1 in each of its 2 torches), 1 per note block</small></span><b></b></li>`;
    drawGuide();
  }

  // ---------- preview (Web Audio, synthesized tones; no game sounds) ----------
  function voice(ac, out, inst, pitch, at) {
    const f = 440 * 2 ** ((pitch - 69) / 12), g = ac.createGain(), env = (a, d, peak = 0.25) => {
      g.gain.setValueAtTime(0.0001, at); g.gain.linearRampToValueAtTime(peak, at + a); g.gain.exponentialRampToValueAtTime(0.0001, at + a + d); return at + a + d;
    };
    g.connect(out);
    const osc = (type, freq, end, gain = 1) => { const o = ac.createOscillator(), k = ac.createGain(); o.type = type; o.frequency.setValueAtTime(freq, at); k.gain.value = gain; o.connect(k).connect(g); o.start(at); o.stop(end + 0.05); S.playing.push(o); return o; };
    const noise = (end, hp) => { // one shared 0.3 s noise buffer per audio context
      if (!S.noise) { S.noise = ac.createBuffer(1, ac.sampleRate * 0.3, ac.sampleRate); const d = S.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
      const s = ac.createBufferSource(), h = ac.createBiquadFilter(); s.buffer = S.noise; S.playing.push(s); h.type = 'highpass'; h.frequency.value = hp; s.connect(h).connect(g); s.start(at); s.stop(end + 0.05); };
    const lp = (o, hz) => { o.disconnect(); const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = hz; o.connect(fl).connect(g); };
    let end;
    switch (inst) {
      case 'bass': end = env(0.005, 0.6, 0.35); osc('sine', f, end); osc('triangle', f, end, 0.4); break;
      case 'didgeridoo': end = env(0.02, 0.5, 0.2); lp(osc('sawtooth', f, end), 600); break;
      case 'guitar': end = env(0.003, 0.5); lp(osc('sawtooth', f, end), 2200); break;
      case 'flute': end = env(0.04, 0.4, 0.22); osc('sine', f, end); osc('sine', 2 * f, end, 0.15); break;
      case 'bell': end = env(0.002, 1.5, 0.2); osc('sine', f, end); osc('sine', 2.76 * f, end, 0.3); break;
      case 'chime': end = env(0.002, 1.6, 0.18); osc('sine', f, end); osc('sine', 3 * f, end, 0.35); break;
      case 'xylophone': end = env(0.001, 0.25, 0.3); osc('sine', f, end); osc('sine', 4 * f, end, 0.2); break;
      case 'iron_xylophone': end = env(0.002, 0.6, 0.22); osc('sine', f, end); osc('triangle', 2 * f, end, 0.3); break;
      case 'bit': end = env(0.002, 0.3, 0.12); osc('square', f, end); break;
      case 'banjo': end = env(0.001, 0.35, 0.22); lp(osc('sawtooth', f, end), 3500); break;
      case 'pling': end = env(0.003, 0.9, 0.18); osc('sine', f, end); osc('square', f, end, 0.15); break;
      case 'cow_bell': end = env(0.001, 0.3, 0.2); osc('square', f, end, 0.6); osc('square', 1.48 * f, end, 0.4); break;
      case 'basedrum': { end = env(0.001, 0.22, 0.6); const o = osc('sine', 150, end); o.frequency.exponentialRampToValueAtTime(45, at + 0.2); break; }
      case 'snare': end = env(0.001, 0.15, 0.3); noise(end, 1800); break;
      case 'hat': end = env(0.001, 0.05, 0.25); noise(end, 7000); break;
      default: end = env(0.004, 0.8, 0.25); osc('triangle', f, end); osc('sine', 2 * f, end, 0.2); // harp
    }
  }
  function play() {
    stop();
    const ac = S.ctx ??= new AudioContext(), out = ac.createGain(), t0 = ac.currentTime + 0.15;
    out.gain.value = 0.7; out.connect(ac.destination);
    for (const n of S.m.notes) voice(ac, out, n.inst, INSTRUMENTS[n.inst].base + n.note, t0 + (n.tick - 1) * TICK);
    S.out = out;
    $('songStop').disabled = false;
    S.end = setTimeout(stop, ((S.m.ticks - 1) * TICK + 2) * 1000); // w17: the preview's last note has rung out: Stop goes off
    window.blockshotSongPreview = { notes: S.m.notes.length, seconds: S.m.ticks * TICK, startedAt: t0, state: ac.state };
  }
  function stop() { clearTimeout(S.end); for (const o of S.playing) try { o.stop(); } catch {} S.out?.disconnect(); S.playing = []; $('songStop').disabled = true; }
  $('songPlay').addEventListener('click', async () => {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* w17: iOS: play even with the silent switch on */ }
    await (S.ctx ??= new AudioContext()).resume(); play();
  });
  $('songStop').addEventListener('click', stop);

  // ---------- downloads ----------
  const save = saveFile; // w17: save.js
  const how = steps => { const ol = $('songHow'); ol.innerHTML = steps.map(s => `<li>${esc(s)}</li>`).join(''); ol.hidden = false; };
  const dlBtn = (id, make) => $(id).addEventListener('click', async () => { // w17: a failed file says so here
    const m = S.m;
    try { const [bytes, file, steps] = await make(m); save(bytes, file); how(steps); }
    catch (e) { console.error(e); how([`Could not make that file: ${e.message || e}`]); }
  });
  dlBtn('songJava', async m => { const i = machineInfo(m).java; return [await exportMachineDatapack(m), i.file, i.steps]; });
  dlBtn('songBedrock', async m => { const i = machineInfo(m).bedrock; return [await exportMachineMcpack(m), i.file, i.steps]; });
  dlBtn('songLit', async m => [await machineLitematic(m), `blockshot-${machineSlug(m)}.litematic`, ['Litematica: put the file in .minecraft/schematics and load it. The start button is at the front left; the front faces south.']]);
  dlBtn('songSchem', async m => [await machineSchem(m), `blockshot-${machineSlug(m)}.schem`, ['WorldEdit / FAWE / Axiom: //schem load, then //paste. The start button is at the front left; the front faces south.']]);

  // ---------- build guide: each layer from above ----------
  function layerCanvas(m, y, cell) {
    const c = document.createElement('canvas'); c.width = m.sx * cell; c.height = m.sz * cell;
    const g = c.getContext('2d'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold ${Math.round(cell * 0.55)}px Inter,sans-serif`;
    const ARROW = { e: [1, 0], w: [-1, 0], s: [0, 1], n: [0, -1] }, OUT = { e: 'w', w: 'e', s: 'n', n: 's' };
    for (let z = 0; z < m.sz; z++) for (let x = 0; x < m.sx; x++) {
      const b = m.grid[(y * m.sz + z) * m.sx + x];
      if (b < 0) continue;
      const B = m.blocks[b], X = x * cell, Z = z * cell;
      g.fillStyle = COLOR[B.item] ?? '#888'; g.fillRect(X, Z, cell, cell);
      g.strokeStyle = '#0005'; g.strokeRect(X + 0.5, Z + 0.5, cell - 1, cell - 1);
      g.fillStyle = B.kind === 'note' || B.item === 'soul sand' ? '#fff' : '#111';
      if (B.kind === 'note') g.fillText(B.note, X + cell / 2, Z + cell / 2);
      else if (B.kind === 'repeater') { // arrow toward the output and the delay (right-clicks = delay - 1)
        const [dx, dz] = ARROW[OUT[B.from]];
        g.strokeStyle = '#b61a05'; g.lineWidth = 2; g.beginPath(); g.moveTo(X + cell / 2 - dx * cell * 0.35, Z + cell / 2 - dz * cell * 0.35); g.lineTo(X + cell / 2 + dx * cell * 0.35, Z + cell / 2 + dz * cell * 0.35); g.stroke();
        g.fillStyle = '#b61a05'; g.fillRect(X + cell / 2 + dx * cell * 0.3 - 2, Z + cell / 2 + dz * cell * 0.3 - 2, 4, 4);
        g.fillStyle = '#111'; g.fillText(B.delay, X + cell / 2 - dz * cell * 0.25, Z + cell / 2 + dx * cell * 0.25); g.lineWidth = 1;
      } else if (B.kind === 'button') g.fillText('B', X + cell / 2, Z + cell / 2);
      else if (B.kind === 'sign') g.fillText('S', X + cell / 2, Z + cell / 2);
    }
    return c;
  }
  const LAYER_NAMES = ['Layer 1 (ground): stone under every repeater, an instrument block under every side note block',
    'Layer 2: the line of repeaters and blocks, side note blocks, the sign', 'Layer 3: note blocks on top of blocks, the button'];
  const GUIDE_TEXT = ['Numbers on note blocks: right-click a fresh note block that many times to tune it (0 = leave it). Set it after the block under it is in place.',
    'Arrows are repeaters, pointing the way the signal goes. The small number is its delay: right-click it (number − 1) times.',
    'The front (the sign and button) is at the bottom of each picture. Never put a block on top of a note block: it would go silent.'];
  function drawGuide() {
    const m = S.m, cell = Math.max(8, Math.min(22, Math.floor(560 / Math.max(m.sx, m.sz))));
    $('songGuideInfo').innerHTML = GUIDE_TEXT.map(t => `<small>${esc(t)}</small>`).join('');
    $('songLayers').replaceChildren(...[0, 1, 2].map(y => { const d = document.createElement('div'); d.innerHTML = `<small>${LAYER_NAMES[y]}</small>`; d.append(layerCanvas(m, y, cell)); return d; }));
  }
  $('songPrint').addEventListener('click', () => {
    const m = S.m, w = open('', '_blank');
    if (!w) return msg('Allow pop-ups to open the printable guide.');
    const imgs = [0, 1, 2].map(y => `<h3>${LAYER_NAMES[y]}</h3><img src="${layerCanvas(m, y, 24).toDataURL()}" style="max-width:100%;image-rendering:pixelated">`).join('');
    w.document.write(`<!doctype html><title>${esc(S.title)}: note-block machine</title><body style="font:14px sans-serif;max-width:900px;margin:auto">
<h1>${esc(S.title)}: note-block machine</h1><p>${m.sx} × ${m.sy} × ${m.sz} blocks, ${m.notes.length} note blocks, ${seconds(m).toFixed(1)} s. Made with Blockshot.</p>
<h2>Materials</h2><ul>${materials(m).map(([it, k]) => `<li>${esc(it)}: ${k} (${stacks(k)})</li>`).join('')}</ul>
<h2>How to read the pictures</h2><ul>${GUIDE_TEXT.map(t => `<li>${esc(t)}</li>`).join('')}</ul>${imgs}</body>`);
    w.document.close(); w.print?.();
  });
  return {
    useNotes, useFile, example, get machine() { return S.m; }, get arrangement() { return S.a; },
    activate() { active = true; if (S.m) draw(); else example(); },
    deactivate() { active = false; stop(); },
  };
}
