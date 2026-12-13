// Song -> note-block events (pure, Node-testable). MIDI parser and writer of our own (no dependency), instrument
// choice by MIDI program and pitch range, tempo fit to the 0.1 s redstone grid, chord cap, length cap.
// A note: { t, dur (seconds), pitch (MIDI number), vel (1..127), ch (0..15), prog (0..127), track }.

// ---------- note-block instruments (verified in game: Java 26.3 instrument state under each block) ----------
// base = MIDI pitch of note 0 (F#); each covers 2 octaves (notes 0..24). block = what goes under the note block.
export const INSTRUMENTS = {
  harp: { base: 54, block: 'dirt' },
  bass: { base: 30, block: 'oak_planks' },
  didgeridoo: { base: 30, block: 'pumpkin' },
  guitar: { base: 42, block: 'white_wool' },
  flute: { base: 66, block: 'clay' },
  bell: { base: 78, block: 'gold_block' },
  chime: { base: 78, block: 'packed_ice' },
  xylophone: { base: 78, block: 'bone_block' },
  iron_xylophone: { base: 54, block: 'iron_block' },
  bit: { base: 54, block: 'emerald_block' },
  banjo: { base: 54, block: 'hay_block' },
  pling: { base: 54, block: 'glowstone' },
  cow_bell: { base: 66, block: 'soul_sand' },
  basedrum: { base: 54, block: 'stone', drum: true },
  snare: { base: 54, block: 'sand', drum: true },
  hat: { base: 54, block: 'glass', drum: true },
};
export const TICK = 0.1;          // one repeater tick, seconds
export const MAX_SECONDS = 90;    // longest song we build
export const MAX_CHORD = 3;       // note blocks one step of the machine can play at once (see redstone.js)

// ---------- MIDI reading ----------
export function parseMidi(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let p = 0;
  const u32 = () => { const v = (b[p] << 24 | b[p + 1] << 16 | b[p + 2] << 8 | b[p + 3]) >>> 0; p += 4; return v; };
  const u16 = () => { const v = b[p] << 8 | b[p + 1]; p += 2; return v; };
  const str = n => { const s = String.fromCharCode(...b.subarray(p, p + n)); p += n; return s; };
  const vlq = () => { let v = 0, c; do { if (p >= b.length) throw new Error('truncated'); c = b[p++]; v = v * 128 + (c & 127); } while (c & 128); return v; };
  if (b.length < 14 || str(4) !== 'MThd') throw new Error('Not a MIDI file (no MThd header).');
  const hl = u32(), format = u16(), ntrk = u16(), div = u16();
  p = 8 + hl;
  if (div & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported.');
  if (!div) throw new Error('This MIDI file has no timing (division 0).');
  const raw = [], tempos = [];
  let base = 0; // format 2: each track is its own pattern; they play one after another (track k starts where k-1 ended)
  for (let t = 0; t < ntrk && p + 8 <= b.length; t++) {
    const id = str(4), len = u32(), end = Math.min(b.length, p + len);
    if (id !== 'MTrk') { p = end; t--; continue; }
    let tick = base, run = 0;
    const prog = new Uint8Array(16), on = new Map();
    while (p < end) {
      tick += vlq();
      let st = b[p];
      if (st & 0x80) p++; else st = run; // running status
      if (st === 0xFF) {
        const type = b[p++], n = vlq();
        const us = b[p] << 16 | b[p + 1] << 8 | b[p + 2];
        if (type === 0x51 && n === 3 && us > 0) tempos.push([tick, us]); // tempo 0 would stop time: ignored
        p += n; if (type === 0x2F) break;
        continue;
      }
      if (st === 0xF0 || st === 0xF7) { const n = vlq(); p += n; continue; } // (not p += vlq(): p is read before vlq moves it)
      if (!(st & 0x80)) throw new Error('bad MIDI event');
      run = st;
      const ty = st & 0xF0, ch = st & 15;
      if (ty === 0xC0 || ty === 0xD0) { if (ty === 0xC0) prog[ch] = b[p]; p += 1; continue; }
      const d1 = b[p], d2 = b[p + 1]; p += 2;
      const key = ch * 128 + d1;
      if (ty === 0x90 && d2 > 0) {
        if (on.has(key)) close(key, tick);
        on.set(key, { tick, vel: d2, ch, prog: prog[ch], pitch: d1 });
      } else if (ty === 0x80 || ty === 0x90) close(key, tick);
    }
    for (const k of [...on.keys()]) close(k, tick);
    p = end;
    if (format === 2) base = tick;
    function close(k, at) { const s = on.get(k); if (!s) return; on.delete(k); raw.push({ ...s, end: at, track: t }); }
  }
  // tempo map (any track, format 0 or 1): ticks -> seconds
  tempos.sort((x, y) => x[0] - y[0]);
  const map = [[0, 0, 500000]]; // [tick, seconds at tick, microseconds per quarter]
  for (const [tk, us] of tempos) { const [t0, s0, u0] = map[map.length - 1]; map.push([tk, s0 + (tk - t0) * u0 / div / 1e6, us]); }
  const sec = tk => { // binary search: the last tempo change at or before tick tk
    let lo = 0, hi = map.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (map[mid][0] <= tk) lo = mid; else hi = mid - 1; }
    const [t0, s0, u0] = map[lo]; return s0 + (tk - t0) * u0 / div / 1e6;
  };
  const notes = raw.map(r => ({ t: sec(r.tick), dur: Math.max(0, sec(r.end) - sec(r.tick)), pitch: r.pitch, vel: r.vel, ch: r.ch, prog: r.prog, track: r.track }))
    .sort((x, y) => x.t - y.t || x.pitch - y.pitch);
  return { format, notes, bpm: 60e6 / (tempos[0]?.[1] ?? 500000) };
}

// ---------- MIDI writing (built-in example songs and tests) ----------
// song: { bpm, tracks: [{ prog?, ch?, notes: [[startBeat, beats, pitch, vel?], ...] }] } -> format-1 .mid bytes
export function writeMidi({ bpm = 120, tracks }) {
  const PPQ = 480, out = [];
  const u32 = v => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255];
  const vlq = v => { const a = [v & 127]; while ((v >>>= 7)) a.unshift(v & 127 | 128); return a; };
  out.push(...[77, 84, 104, 100], ...u32(6), 0, 1, 0, tracks.length + 1, PPQ >> 8, PPQ & 255);
  const chunk = ev => {
    const data = [];
    ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let last = 0;
    for (const [tk, , bytes] of ev) { data.push(...vlq(tk - last), ...bytes); last = tk; }
    data.push(0, 0xFF, 0x2F, 0);
    out.push(...[77, 84, 114, 107], ...u32(data.length), ...data);
  };
  const us = Math.round(60e6 / bpm);
  chunk([[0, 0, [0xFF, 0x51, 3, us >> 16 & 255, us >> 8 & 255, us & 255]]]);
  for (const [k, tr] of tracks.entries()) {
    const ch = tr.ch ?? (k >= 9 ? k + 1 : k), ev = [[0, 0, [0xC0 | ch, tr.prog ?? 0]]];
    for (const [s, d, pitch, vel = 96] of tr.notes) {
      ev.push([Math.round(s * PPQ), 2, [0x90 | ch, pitch, vel]]);
      ev.push([Math.round((s + d) * PPQ), 1, [0x80 | ch, pitch, 0]]); // offs sort before ons at the same tick
    }
    chunk(ev);
  }
  return Uint8Array.from(out);
}

// ---------- instrument choice ----------
const inRange = (inst, pitch) => pitch >= INSTRUMENTS[inst].base && pitch <= INSTRUMENTS[inst].base + 24;
// General MIDI program family -> preferred note-block instrument
export function programInstrument(prog) {
  if (prog >= 8 && prog <= 10) return 'bell';             // celesta, glockenspiel, music box
  if (prog === 11 || prog === 12) return 'iron_xylophone';  // vibraphone, marimba
  if (prog === 13) return 'xylophone';
  if (prog === 14 || prog === 15) return 'chime';           // tubular bells, dulcimer
  if (prog >= 24 && prog <= 31) return 'guitar';
  if (prog >= 32 && prog <= 39) return 'bass';
  if (prog >= 56 && prog <= 63) return 'didgeridoo';        // brass: low and buzzy
  if (prog >= 64 && prog <= 79) return 'flute';             // reed + pipe
  if (prog >= 80 && prog <= 87) return 'bit';               // synth lead
  if (prog >= 88 && prog <= 95) return 'pling';             // synth pad
  if (prog === 105 || prog === 106 || prog === 107) return 'banjo';
  if (prog >= 112 && prog <= 119) return 'cow_bell';
  return 'harp';                                            // pianos, organs, strings, everything else
}
// Same sound family, other octaves: if the preferred instrument can't reach a pitch, try these in order.
const LOWER = ['guitar', 'bass'], HIGHER = ['flute', 'bell'];
export function pickInstrument(pitch, pref) {
  if (inRange(pref, pitch)) return { inst: pref, pitch, folded: 0 };
  for (const alt of pitch < INSTRUMENTS[pref].base ? LOWER : HIGHER) if (inRange(alt, pitch)) return { inst: alt, pitch, folded: 0 };
  // still out of reach (below F#1 or above F#7): fold by octaves into the nearest instrument
  const inst = pitch < 54 ? 'bass' : 'bell', { base } = INSTRUMENTS[inst];
  let p = pitch; while (p < base) p += 12; while (p > base + 24) p -= 12;
  return { inst, pitch: p, folded: Math.round((p - pitch) / 12) };
}
// General MIDI percussion key (channel 10) -> drum instrument
export function drumInstrument(key) {
  if (key === 35 || key === 36) return { inst: 'basedrum', note: 0 };
  if ([37, 38, 39, 40].includes(key)) return { inst: 'snare', note: 12 };
  if ([41, 43, 45, 47, 48, 50].includes(key)) return { inst: 'basedrum', note: 12 }; // toms
  return { inst: 'hat', note: key >= 49 ? 18 : 12 };                                 // hats, cymbals, the rest
}

// ---------- tempo fit ----------
// Song time g seconds per redstone tick: choose g so onsets land on whole ticks (small rounding error) without
// slowing or speeding the song much. Returns { g, err } (err = mean |rounding| in ticks).
const FIT_MAX = 4000; // onsets scored per grid; a longer list is thinned evenly (301 grids x every onset is slow)
export function fitGrid(onsets) {
  let t = [...new Set(onsets.map(x => Math.round(x * 1000) / 1000))].sort((a, b) => a - b);
  if (t.length < 2) return { g: TICK, err: 0 };
  if (t.length > FIT_MAX) { const k = t.length / FIT_MAX; t = Array.from({ length: FIT_MAX }, (_, i) => t[Math.floor(i * k)]); }
  let best = null;
  for (let g = 0.05; g <= 0.2 + 1e-9; g += 0.0005) {
    let e = 0;
    for (const x of t) { const q = (x - t[0]) / g; e += Math.abs(q - Math.round(q)); }
    e /= t.length;
    // squash collisions: two different onsets on one tick lose a note
    let merged = 0;
    for (let k = 1; k < t.length; k++) if (Math.round((t[k] - t[0]) / g) === Math.round((t[k - 1] - t[0]) / g)) merged++;
    const score = e + 0.5 * merged / t.length + 0.6 * Math.abs(Math.log(g / TICK));
    if (!best || score < best.score) best = { g, err: e, score };
  }
  return { g: Math.round(best.g * 10000) / 10000, err: best.err };
}

// ---------- notes -> events ----------
// -> { events: [{ tick, notes: [{ inst, note, pitch, vel }] }], ticks, speed, seconds, cut, dropped, folded, info }
// speed = playback speed vs the original (1 = same tempo). tick 1 is the first note (one repeater after the button).
export function arrange(notes, { maxSeconds = MAX_SECONDS, maxChord = MAX_CHORD } = {}) {
  notes = notes.filter(n => n.vel > 0 && n.pitch >= 0 && n.pitch < 128);
  if (!notes.length) throw new Error('No notes found in this song.');
  let t0 = Infinity; for (const n of notes) if (n.t < t0) t0 = n.t; // a loop: Math.min(...notes) overflows the stack on big songs
  // the slowest grid (0.2 s per tick) fits 2 x maxSeconds of the song: anything later is cut for every grid, so drop it
  // before the tempo fit (a long song then costs no more than a short one)
  const far = t0 + 2 * maxSeconds, kept = notes.filter(n => n.t <= far);
  let cut = notes.length - kept.length;
  notes = kept;
  const { g, err } = fitGrid(notes.map(n => n.t));
  // each track (+channel, program) keeps its instrument family and moves by whole octaves as one, so its tune keeps
  // its shape: the shift that puts the most of its notes in the instrument's range (a glockenspiel part goes up)
  const shift = new Map();
  for (const n of notes) {
    if (n.ch === 9) continue;
    const k = `${n.track}:${n.ch}:${n.prog}`;
    if (!shift.has(k)) shift.set(k, { pref: programInstrument(n.prog), list: [] });
    shift.get(k).list.push(n.pitch);
  }
  for (const v of shift.values()) {
    let best = 0, most = -1;
    for (const s of [0, 12, -12, 24, -24, 36, -36]) { const c = v.list.filter(p => inRange(v.pref, p + s)).length; if (c > most) { most = c; best = s; } }
    v.s = best;
  }
  const byTick = new Map();
  let folded = 0;
  const maxTick = Math.floor(maxSeconds / TICK);
  for (const n of notes) {
    const tick = 1 + Math.round((n.t - t0) / g);
    if (tick > maxTick) { cut++; continue; }
    let e;
    if (n.ch === 9) { const d = drumInstrument(n.pitch); e = { inst: d.inst, note: d.note, pitch: INSTRUMENTS[d.inst].base + d.note, drum: true }; }
    else {
      const { pref, s } = shift.get(`${n.track}:${n.ch}:${n.prog}`), k = pickInstrument(n.pitch + s, pref);
      if (k.folded || s) folded++;
      e = { inst: k.inst, note: k.pitch - INSTRUMENTS[k.inst].base, pitch: k.pitch };
    }
    e.vel = n.vel; e.src = n.pitch;
    if (!byTick.has(tick)) byTick.set(tick, []);
    byTick.get(tick).push(e);
  }
  let dropped = 0;
  const events = [...byTick].sort((a, b) => a[0] - b[0]).map(([tick, list]) => {
    // same block twice in one tick sounds once: keep one per (instrument, note)
    const uniq = [...new Map(list.map(e => [e.inst + ':' + e.note, e])).values()];
    dropped += list.length - uniq.length;
    // keep the top (melody) and the bottom (bass) first, then the loudest
    uniq.sort((a, b) => b.pitch - a.pitch);
    const keep = uniq.length <= maxChord ? uniq : [uniq[0], uniq[uniq.length - 1], ...uniq.slice(1, -1).sort((a, b) => b.vel - a.vel)].slice(0, maxChord);
    dropped += uniq.length - keep.length;
    return { tick, notes: keep.map(({ inst, note, pitch, vel }) => ({ inst, note, pitch, vel })) };
  });
  const ticks = events.length ? events[events.length - 1].tick : 0;
  return { events, ticks, seconds: ticks * TICK, speed: g / TICK, gridError: err, cut, dropped, folded };
}

// Plain-words summary of what changed while fitting the song
export function describe(a) {
  const out = [`${a.events.length} steps, ${a.events.reduce((s, e) => s + e.notes.length, 0)} note blocks, ${a.seconds.toFixed(1)} s.`];
  if (Math.abs(a.speed - 1) > 0.02) out.push(`Played ${a.speed > 1 ? 'faster' : 'slower'} (${Math.round(100 * a.speed)}% speed) so every note lands on a redstone tick (0.1 s).`);
  if (a.cut) out.push(`Cut after ${MAX_SECONDS} s (${a.cut} later notes left out).`);
  if (a.dropped) out.push(`${a.dropped} notes left out where more than ${MAX_CHORD} play at once (or the same note twice).`);
  if (a.folded) out.push(`${a.folded} notes moved by octaves into note-block range.`);
  return out;
}

// ---------- built-in example songs (public domain melodies, written note by note here) ----------
// [startBeat, beats, pitch]
const seq = (notes, start = 0) => { const out = []; let b = start; for (const [p, d] of notes) { if (p) out.push([b, d, p]); b += d; } return out; };
const C4 = 60, D4 = 62, E4 = 64, F4 = 65, G4 = 67, A4 = 69, B3 = 59, G3 = 55, C3 = 48, F3 = 53, G2 = 43;
const ODE_A = [[E4, 1], [E4, 1], [F4, 1], [G4, 1], [G4, 1], [F4, 1], [E4, 1], [D4, 1], [C4, 1], [C4, 1], [D4, 1], [E4, 1]];
const ODE = [...ODE_A, [E4, 1.5], [D4, 0.5], [D4, 2], ...ODE_A, [D4, 1.5], [C4, 0.5], [C4, 2],
  [D4, 1], [D4, 1], [E4, 1], [C4, 1], [D4, 1], [E4, 0.5], [F4, 0.5], [E4, 1], [C4, 1], [D4, 1], [E4, 0.5], [F4, 0.5], [E4, 1], [D4, 1], [C4, 1], [D4, 1], [G3, 2],
  ...ODE_A, [D4, 1.5], [C4, 0.5], [C4, 2]];
const TW_A = [[C4, 1], [C4, 1], [G4, 1], [G4, 1], [A4, 1], [A4, 1], [G4, 2], [F4, 1], [F4, 1], [E4, 1], [E4, 1], [D4, 1], [D4, 1], [C4, 2]];
const TW_B = [[G4, 1], [G4, 1], [F4, 1], [F4, 1], [E4, 1], [E4, 1], [D4, 2]];
const TWINKLE = [...TW_A, ...TW_B, ...TW_B, ...TW_A];
// a bass note on every bar's first beat (4 beats a bar), from a chord root per bar
const bass = roots => roots.map((p, k) => [k * 4, 2, p]);
export const EXAMPLES = [
  { id: 'ode', title: 'Ode to Joy', by: 'Beethoven (public domain)', song: { bpm: 132, tracks: [
    { prog: 0, notes: seq(ODE) },
    { prog: 32, notes: bass([C3, G2, C3, G2, C3, G2, C3, G2, G2, C3, G2, C3, C3, G2, C3, G2]) },
  ] } },
  { id: 'twinkle', title: 'Twinkle Twinkle', by: 'traditional (public domain)', song: { bpm: 112, tracks: [
    { prog: 9, notes: seq(TWINKLE) },
    { prog: 32, notes: bass([C3, F3, C3, G2, C3, G2, C3, G2, C3, F3, C3, G2]) },
  ] } },
];
