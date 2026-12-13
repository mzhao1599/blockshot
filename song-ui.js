// "Song -> note blocks" panel (W13): drop a MIDI file or an audio clip, hear a preview of what the machine will
// play, see the machine in 3D, download it for Java or Bedrock, plus a material list and a printable guide.
// Mounted by one marked hook in app.js into #slot-song. All song logic: song.js; layout: redstone.js;
// game files: export-redstone.js. Audio transcription: Spotify Basic Pitch (Apache-2.0 code and weights),
// loaded from the CDN only when someone drops an audio file.
import { parseMidi, writeMidi, arrange, describe, EXAMPLES, INSTRUMENTS, MAX_SECONDS, TICK } from './song.js';
import { layoutMachine, materials, viewModel, machineMesh, seconds } from './redstone.js';
import { exportMachineDatapack, exportMachineMcpack, machineLitematic, machineSchem, machineInfo, machineSlug } from './export-redstone.js';
import { createView } from './view3d.js';
import { stacks } from './core.js';

const BP = 'https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1';
const CSS = `#song .songGrid{display:grid;grid-template-columns:minmax(0,320px) minmax(0,1fr);gap:20px}
@media(max-width:820px){#song .songGrid{grid-template-columns:minmax(0,1fr)}}
#song aside{display:flex;flex-direction:column;gap:12px}
#songView{position:relative;background:var(--sky);border-radius:12px;overflow:hidden;height:min(56vh,520px);min-height:320px}
#songView canvas{display:block;width:100%;height:100%;touch-action:none}
#songStats{position:absolute;left:12px;bottom:10px;background:light-dark(#ffffffd9,#0b1620d9);padding:6px 10px;border-radius:8px;font-size:14px}
#songMsg,#song small{color:var(--mute);font-size:14px;display:block}
#songMsg ul{margin:4px 0;padding-left:18px}
#songHow{margin:6px 0;padding-left:20px;font-size:14px}
#songMats{list-style:none;margin:0;padding:0}
#songMats li{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:10px;align-items:center;padding:5px 0;border-bottom:1px solid var(--line);font-size:15px}
#songMats i{width:22px;height:22px;border-radius:4px;display:inline-block;box-shadow:inset 0 0 0 1px #0003}
#songMats b{font-variant-numeric:tabular-nums}
#songLayers{display:flex;flex-direction:column;gap:10px}
#songLayers canvas{max-width:100%;border-radius:6px;background:var(--line);image-rendering:pixelated}
#song .panel{margin-top:16px}`;
const COLOR = { 'note block': '#623f2c', 'redstone repeater': '#a0a0a0', 'smooth stone': '#a0a0a0', 'oak button': '#a5864f', 'oak sign': '#a5864f',
  dirt: '#8a6346', 'oak planks': '#a5864f', pumpkin: '#c7771c', 'white wool': '#eaeded', clay: '#a1a7b4', 'gold block': '#f7d345', 'packed ice': '#8fb4fb',
  'bone block': '#e5e2d0', 'iron block': '#dddddd', 'emerald block': '#39ce63', 'hay block': '#a88d27', glowstone: '#b8976f', 'soul sand': '#544035',
  stone: '#7e7e7e', sand: '#dbcfa3', glass: '#c8e1e6' };
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export function mountSong({ slot }) {
  document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
  const sec = document.createElement('section');
  sec.className = 'wrap'; sec.id = 'song';
  sec.style.display = 'block';
  sec.innerHTML = `<h2>Song → note blocks</h2>
<p style="margin:0 0 12px">Drop a song and get a redstone note-block machine. Build it in your world with one command, press its button, and it plays the song.</p>
<div class="songGrid">
<aside>
  <div class="drop" id="songDrop" tabindex="0" role="button" aria-label="Choose or drop a song (MIDI or audio)">
    <div><b>Drop a song</b>: a MIDI file (.mid), or a short audio clip (mp3, wav, m4a)</div>
    <input type="file" id="songFile" accept=".mid,.midi,audio/*,audio/midi" hidden>
  </div>
  <div class="row">${EXAMPLES.map(e => `<button data-ex="${e.id}" title="${esc(e.by)}">${esc(e.title)}</button>`).join('')}</div>
  <div id="songMsg" role="status">MIDI gives exact notes. Audio is turned into notes by a small AI model in your browser (first time: about 1 MB of model plus the TensorFlow.js library).</div>
  <div class="bar"><i id="songProg"></i></div>
  <div class="row"><button class="go" id="songPlay" disabled>▶ Preview</button><button id="songStop" disabled>■ Stop</button></div>
  <div class="row"><button class="go" id="songJava" disabled>Java datapack</button><button class="go" id="songBedrock" disabled>Bedrock .mcpack</button></div>
  <div class="row"><button id="songLit" disabled>.litematic</button><button id="songSchem" disabled>.schem</button></div>
  <ol id="songHow" hidden></ol>
  <small>The preview uses simple synthesized tones, close to the note-block instruments.</small>
</aside>
<div id="songView"><div id="songStats">Pick a song to see its machine</div></div>
</div>
<div class="songGrid">
<div class="panel"><h2>Materials</h2><ul id="songMats"></ul></div>
<div class="panel"><h2>Build it by hand</h2><div id="songGuideInfo"><small>Pick a song first.</small></div><div id="songLayers"></div>
  <button id="songPrint" disabled style="margin-top:10px">Printable guide</button></div>
</div>`;
  slot.append(sec);
  const $ = id => sec.querySelector('#' + id);
  const S = { m: null, a: null, title: '', ctx: null, playing: [] };
  let view = null; // the 3D view starts when the first machine is ready (one more WebGL context only if used)
  const msg = (html, list = []) => { $('songMsg').innerHTML = esc(html) + (list.length ? `<ul>${list.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''); };
  const prog = f => { $('songProg').style.width = (f * 100).toFixed(1) + '%'; };

  // ---------- input ----------
  async function useNotes(notes, title) {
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
    const title = f.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Song';
    const buf = new Uint8Array(await f.arrayBuffer());
    const isMidi = buf[0] === 0x4D && buf[1] === 0x54 && buf[2] === 0x68 && buf[3] === 0x64; // "MThd"
    if (isMidi) { try { return useNotes(parseMidi(buf).notes, title); } catch (e) { return msg(`That MIDI file could not be read: ${e.message}`); } }
    try { return useNotes(await transcribe(buf), title); } catch (e) { console.error(e); msg(`Could not turn that file into notes: ${e.message || e}. Try a MIDI file instead.`); }
  }
  // Audio -> notes with Basic Pitch: decode, mono 22050 Hz, at most MAX_SECONDS
  async function transcribe(buf) {
    msg('Reading the audio…'); prog(0.02);
    const ac = new AudioContext();
    let audio;
    try { audio = await ac.decodeAudioData(buf.buffer); } catch { throw new Error('this browser cannot decode that audio file'); } finally { ac.close(); }
    const len = Math.min(audio.duration, MAX_SECONDS), off = new OfflineAudioContext(1, Math.ceil(len * 22050), 22050);
    const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
    const mono = (await off.startRendering()).getChannelData(0);
    msg('Loading the note-finding model (Basic Pitch, about 1 MB, plus TensorFlow.js)…'); prog(0.08);
    const BPm = await import(/* webpackIgnore: true */ `${BP}/+esm`);
    const bp = S.bp ??= new BPm.BasicPitch(`${BP}/model/model.json`); // the model loads once per page
    const frames = [], onsets = [], contours = [];
    msg(`Listening for notes in ${len.toFixed(0)} s of audio…`);
    await bp.evaluateModel(mono, (f, o, c) => { for (const r of f) frames.push(r); for (const r of o) onsets.push(r); for (const r of c) contours.push(r); }, p => prog(0.1 + 0.85 * p));
    const ev = BPm.noteFramesToTime(BPm.addPitchBendsToNoteEvents(contours, BPm.outputToNotesPoly(frames, onsets, 0.5, 0.3, 5)));
    prog(1);
    if (!ev.length) throw new Error('no notes found in the audio');
    return ev.map(n => ({ t: n.startTimeSeconds, dur: n.durationSeconds, pitch: n.pitchMidi, vel: Math.max(1, Math.min(127, Math.round(n.amplitude * 127))), ch: 0, prog: 0, track: 0 }));
  }
  const drop = $('songDrop'), file = $('songFile');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', () => useFile(file.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); useFile(e.dataTransfer.files[0]); });
  sec.querySelectorAll('[data-ex]').forEach(b => b.addEventListener('click', () => {
    const ex = EXAMPLES.find(e => e.id === b.dataset.ex);
    useNotes(parseMidi(writeMidi(ex.song)).notes, ex.title);
  }));

  // ---------- show ----------
  function show() {
    const m = S.m;
    view ??= createView($('songView'));
    view.setModel(viewModel(m), machineMesh(m));
    view.resetFraming?.(); view.frame();
    $('songStats').textContent = `${m.sx} × ${m.sy} × ${m.sz} · ${m.notes.length} note blocks · ${seconds(m).toFixed(1)} s`;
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
    window.blockshotSongPreview = { notes: S.m.notes.length, seconds: S.m.ticks * TICK, startedAt: t0, state: ac.state };
  }
  function stop() { for (const o of S.playing) try { o.stop(); } catch {} S.out?.disconnect(); S.playing = []; $('songStop').disabled = true; }
  $('songPlay').addEventListener('click', async () => { await (S.ctx ??= new AudioContext()).resume(); play(); });
  $('songStop').addEventListener('click', stop);

  // ---------- downloads ----------
  function save(bytes, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes])); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const how = steps => { const ol = $('songHow'); ol.innerHTML = steps.map(s => `<li>${esc(s)}</li>`).join(''); ol.hidden = false; };
  $('songJava').addEventListener('click', async () => { const i = machineInfo(S.m).java; save(await exportMachineDatapack(S.m), i.file); how(i.steps); });
  $('songBedrock').addEventListener('click', async () => { const i = machineInfo(S.m).bedrock; save(await exportMachineMcpack(S.m), i.file); how(i.steps); });
  $('songLit').addEventListener('click', async () => { save(await machineLitematic(S.m), `blockshot-${machineSlug(S.m)}.litematic`); how(['Litematica: put the file in .minecraft/schematics and load it. The start button is at the front left; the front faces south.']); });
  $('songSchem').addEventListener('click', async () => { save(await machineSchem(S.m), `blockshot-${machineSlug(S.m)}.schem`); how(['WorldEdit / FAWE / Axiom: //schem load, then //paste. The start button is at the front left; the front faces south.']); });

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
  return { useNotes, useFile, get machine() { return S.m; }, get arrangement() { return S.a; } };
}
