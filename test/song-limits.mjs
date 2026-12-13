// Song input limits (breakit 18d968a findings 2, 3, 12): huge songs, huge tempo maps, broken or unusual MIDI headers.
// usage: node test/song-limits.mjs   (exit 1 on any failure)
import { parseMidi, arrange, MAX_SECONDS } from '../song.js';

let fails = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fails++; };
const tryIt = f => { try { return { v: f() }; } catch (e) { return { e }; } };

// raw MIDI bytes without spreads (writeMidi spreads its chunks, so it can't make big files)
function midi({ format = 1, div = 480, tracks }) { // tracks: [[deltaTicks, ...eventBytes][]]
  const parts = [], u32 = v => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255];
  const vlq = v => { const a = [v & 127]; while ((v >>>= 7)) a.unshift(v & 127 | 128); return a; };
  parts.push(Uint8Array.from([77, 84, 104, 100, ...u32(6), 0, format, tracks.length >> 8, tracks.length & 255, div >> 8 & 255, div & 255]));
  for (const ev of tracks) {
    const data = [];
    for (const [dt, ...bytes] of ev) { for (const x of vlq(dt)) data.push(x); for (const x of bytes) data.push(x); }
    for (const x of [0, 0xFF, 0x2F, 0]) data.push(x);
    parts.push(Uint8Array.from([77, 84, 114, 107, ...u32(data.length)]), Uint8Array.from(data));
  }
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const tempo = us => [0xFF, 0x51, 3, us >> 16 & 255, us >> 8 & 255, us & 255];

// ---------- finding 2: 130k notes, no stack overflow; notes far past the length cap are cut before the tempo fit ----------
{
  const N = 130000, notes = [];
  for (let k = 0; k < N; k++) notes.push({ t: k * 0.005, dur: 0.1, pitch: 48 + k % 24, vel: 90, ch: 0, prog: 0, track: 0 }); // 650 s of notes
  const t0 = performance.now(), r = tryIt(() => arrange(notes)), ms = performance.now() - t0;
  ok(!r.e, `130k notes arrange without error (${r.e ? r.e.constructor.name + ': ' + r.e.message : 'ok'})`);
  ok(r.v && r.v.seconds <= MAX_SECONDS && r.v.cut > 0, `130k notes: cut at ${MAX_SECONDS} s (${r.v?.seconds?.toFixed(1)} s, ${r.v?.cut} cut)`);
  ok(ms < 1500, `130k notes arrange in ${ms.toFixed(0)} ms (< 1500)`);
}
// ---------- finding 3: a big tempo map parses in linear-ish time ----------
{
  const T = 20000, N = 60000, ctrl = [], notes = [];
  for (let k = 0; k < T; k++) ctrl.push([k ? 24 : 0, ...tempo(400000 + k % 200000)]);
  for (let k = 0; k < N; k++) notes.push([k ? 8 : 0, 0x90, 48 + k % 24, 90], [4, 0x80, 48 + k % 24, 0]);
  const bytes = midi({ tracks: [ctrl, notes] });
  const t0 = performance.now(), r = tryIt(() => parseMidi(bytes)), ms = performance.now() - t0;
  ok(!r.e && r.v.notes.length === N, `20k tempos + 60k notes parse (${r.e ? r.e.message : r.v.notes.length + ' notes'})`);
  ok(ms < 300, `20k tempos + 60k notes parse in ${ms.toFixed(0)} ms (< 300)`);
  // same answer as the plain walk: a note's time is the sum of each tempo span before it
  if (!r.e) {
    const want = tk => { let sec = 0, at = 0, us = 500000; for (let k = 0; k < T; k++) { const tt = k * 24; if (tt > tk) break; sec += (tt - at) * us / 480 / 1e6; at = tt; us = 400000 + k % 200000; } return sec + (tk - at) * us / 480 / 1e6; };
    const k = 31337, tk = k * 12; // note k starts at tick 12k
    const got = r.v.notes.filter(x => x.pitch === 48 + k % 24).map(x => x.t).find(t => Math.abs(t - want(tk)) < 1e-6);
    ok(got !== undefined, `tempo map: note ${k} at ${want(tk).toFixed(4)} s`);
  }
}
// ---------- finding 12: broken or unusual headers ----------
{
  const one = [[0, 0x90, 60, 90], [480, 0x80, 60, 0], [0, 0x90, 62, 90], [480, 0x80, 62, 0]];
  const r = tryIt(() => parseMidi(midi({ div: 0, tracks: [one] })));
  ok(r.e && /division 0|no timing/i.test(r.e.message), `division 0 is refused with a plain message (${r.e ? r.e.message : 'parsed: ' + r.v.notes.map(n => n.t)})`);
  const z = tryIt(() => parseMidi(midi({ tracks: [[[0, ...tempo(0)]], one] })));
  const zt = z.v?.notes.map(n => n.t);
  ok(!z.e && zt && zt[1] > zt[0] && Number.isFinite(zt[1]), `tempo 0 is ignored, notes stay apart (${z.e ? z.e.message : JSON.stringify(zt)})`);
  // format 2: independent patterns, played one after another
  const f2 = tryIt(() => parseMidi(midi({ format: 2, tracks: [one, [[0, 0x90, 64, 90], [480, 0x80, 64, 0]]] })));
  const t2 = f2.v?.notes.map(n => [n.pitch, +n.t.toFixed(3)]);
  ok(!f2.e && JSON.stringify(t2) === JSON.stringify([[60, 0], [62, 0.5], [64, 1]]), `format 2 patterns play in turn (${f2.e ? f2.e.message : JSON.stringify(t2)})`);
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
