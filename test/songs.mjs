// Test songs for the note-block machine, written note by note here (nothing copyrighted).
// EDGE: on the 0.1 s grid at 150 bpm (a 16th = 1 tick), covers every instrument, notes 0 and 24, 3-note chords,
// gaps of 1..4 ticks and rests longer than 4, all hub blocks, and enough steps to wrap rows.
export const EDGE_BPM = 150;
// [program (or 'drum'), MIDI pitch] per single-note step; program picks the instrument (song.js programInstrument)
const SINGLES = [
  [0, 54], [0, 78], [0, 66],          // harp: note 0, note 24, middle  (hub: dirt)
  [32, 30], [32, 54],                 // bass 0 and 24                  (oak planks)
  [56, 40],                           // didgeridoo                     (pumpkin)
  [24, 50],                           // guitar                         (white wool)
  [73, 70],                           // flute                          (clay)
  [9, 85],                            // bell                           (gold block)
  [14, 90],                           // chime                          (packed ice)
  [13, 95],                           // xylophone                      (bone block)
  [11, 60],                           // iron xylophone                 (iron block)
  [80, 62],                           // bit                            (emerald block)
  [105, 64],                          // banjo                          (hay block)
  [88, 67],                           // pling (glowstone: never a hub, sits on a side)
  [113, 72],                          // cow bell (soul sand: side)
  ['drum', 36], ['drum', 38], ['drum', 42], // basedrum (stone hub), snare (sand: side), hat (glass: side)
];
const GAPS = [1, 2, 3, 4, 5, 7, 9, 13, 1, 1, 2, 1, 6];
// -> { bpm, tracks } for song.js writeMidi; one track per program, drums on channel 10
export function edgeSong(repeats = 4) {
  const tr = new Map(), add = (prog, beat, pitch) => {
    if (!tr.has(prog)) tr.set(prog, prog === 'drum' ? { ch: 9, prog: 0, notes: [] } : { prog, notes: [] });
    tr.get(prog).notes.push([beat, 0.25, pitch, 100]);
  };
  let tick = 0, g = 0;
  for (let r = 0; r < repeats; r++) {
    for (const [prog, pitch] of SINGLES) { add(prog, tick / 4, pitch); tick += GAPS[g++ % GAPS.length]; }
    // chords of 3: a harp triad (one on top, two on the sides), and a mixed one (bass + flute + cow bell)
    for (const p of [60, 64, 67]) add(0, tick / 4, p); tick += GAPS[g++ % GAPS.length];
    add(32, tick / 4, 36); add(73, tick / 4, 76); add(113, tick / 4, 70); tick += GAPS[g++ % GAPS.length];
  }
  return { bpm: EDGE_BPM, tracks: [...tr.values()] };
}
