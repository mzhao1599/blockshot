# Verdict for the note-block machine real-game tests. Reads the server log, the cases' .mid files and expect.json.
# 1. every placed block and state (5 placements per case) -- from the check functions' scores / BSFAIL lines
# 2. every played copy, both presses: the notes it played, at which ticks, compared with the SONG: the .mid is parsed
#    here on its own and quantized with the tempo factor g the page reported (song seconds per 0.1 s tick).
#    Java: tick of the first powered=true sample of each note block; note + instrument read from the game.
#    Bedrock: tick each note block first reports redstone power (Script API); instrument from the game's
#    BlockInstrumentComponent of the block below; note from the saved world's block entities (LevelDB), if readable.
# usage: python redstone_check.py java|bedrock <workdir>      (bedrock: LDB=<world db dir> to read note pitches)
import json, os, re, shutil, struct, sys, tempfile
from collections import Counter

ed, W = sys.argv[1], sys.argv[2]
JAVA = ed == 'java'
X = json.load(open(f'{W}/exports/expect.json'))
log = open(f'{W}/log.txt', encoding='utf-8', errors='replace').read()
BASE = {'harp': 54, 'bass': 30, 'didgeridoo': 30, 'guitar': 42, 'flute': 66, 'bell': 78, 'chime': 78, 'xylophone': 78, 'iron_xylophone': 54,
        'bit': 54, 'banjo': 54, 'pling': 54, 'cow_bell': 66, 'basedrum': 54, 'snare': 54, 'hat': 54}
INSTS = ['harp', 'basedrum', 'snare', 'hat', 'bass', 'flute', 'bell', 'guitar', 'chime', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'bit', 'banjo', 'pling']
DRUM = {35: 'basedrum', 36: 'basedrum', 37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare', 41: 'basedrum', 43: 'basedrum', 45: 'basedrum', 47: 'basedrum', 48: 'basedrum', 50: 'basedrum'}
# General MIDI program -> instrument families the note may sound on (the program's own, or its octave neighbours)
def allowed(prog):
    own = ('bell' if 8 <= prog <= 10 else 'iron_xylophone' if prog in (11, 12) else 'xylophone' if prog == 13 else 'chime' if prog in (14, 15)
           else 'guitar' if 24 <= prog <= 31 else 'bass' if 32 <= prog <= 39 else 'didgeridoo' if 56 <= prog <= 63 else 'flute' if 64 <= prog <= 79
           else 'bit' if 80 <= prog <= 87 else 'pling' if 88 <= prog <= 95 else 'banjo' if prog in (105, 106, 107) else 'cow_bell' if 112 <= prog <= 119 else 'harp')
    return {own, 'guitar', 'bass', 'flute', 'bell'}

def midi_notes(path):  # [(seconds, pitch, channel, program)]
    b = open(path, 'rb').read(); p = 14; div = struct.unpack('>H', b[12:14])[0]; raw, tempos = [], []
    while p + 8 <= len(b):
        tid, ln = b[p:p + 4], struct.unpack('>I', b[p + 4:p + 8])[0]; p += 8; end = p + ln
        if tid != b'MTrk': p = end; continue
        tick, run, prog = 0, 0, [0] * 16
        while p < end:
            v = 0
            while True:
                c = b[p]; p += 1; v = v * 128 + (c & 127)
                if not c & 128: break
            tick += v
            st = b[p]
            if st & 0x80: p += 1
            else: st = run
            if st == 0xFF:
                ty = b[p]; p += 1; n = 0
                while True:
                    c = b[p]; p += 1; n = n * 128 + (c & 127)
                    if not c & 128: break
                if ty == 0x51: tempos.append((tick, int.from_bytes(b[p:p + 3], 'big')))
                p += n; continue
            run = st; ty, ch = st & 0xF0, st & 15
            if ty in (0xC0, 0xD0):
                if ty == 0xC0: prog[ch] = b[p]
                p += 1; continue
            d1, d2 = b[p], b[p + 1]; p += 2
            if ty == 0x90 and d2: raw.append((tick, d1, ch, prog[ch]))
        p = end
    tempos.sort(); tm = [(0, 0.0, 500000)]
    for tk, us in tempos: t0, s0, u0 = tm[-1]; tm.append((tk, s0 + (tk - t0) * u0 / div / 1e6, us))
    def sec(tk):
        t0, s0, u0 = [x for x in tm if x[0] <= tk][-1]; return s0 + (tk - t0) * u0 / div / 1e6
    return sorted((sec(t), n, ch, pr) for t, n, ch, pr in raw)

def expected(case):  # Counter of (relative tick, sound) the song asks for; sound = 'pitch' or 'drum:inst'
    exp = json.load(open(f'{W}/exports/{case}.json')); g = exp['g']
    ns = midi_notes(f'{W}/exports/{case}.mid'); t0 = ns[0][0]
    want, fam = Counter(), {}
    for t, pitch, ch, prog in ns:
        k = round((t - t0) / g)
        if ch == 9: want[(k, 'drum:' + DRUM.get(pitch, 'hat'))] += 1
        else: want[(k, pitch)] += 1; fam[(k, pitch)] = allowed(prog)
    return want, fam

allpass = True
def verdict(ok, msg):
    global allpass
    allpass &= bool(ok); print(('PASS ' if ok else 'FAIL ') + msg)

# ---------- 1. blocks ----------
tot = sum(X['expect'].values())
if JAVA:
    got = re.findall(r'ok has (\d+) \[bs\]', log); bad = re.findall(r'BSFAIL (.*)', log)
    verdict(got and int(got[-1]) == tot and not bad, f'blocks and states: {got[-1] if got else 0} of {tot} in place, {len(bad)} wrong' + (f' e.g. {bad[:3]}' if bad else ''))
    perr = [l for l in log.splitlines() if re.search(r"failed to (load|parse)|couldn't load|unknown function|incompatible|Unknown or incomplete command", l)]
    verdict(not perr, f'pack/command errors: {len(perr)}' + (f' e.g. {perr[:3]}' if perr else ''))
else:
    ok = {(m[1], m[2]): int(m[3]) for m in re.finditer(r'for ok:(\w+):(\w+):[^\n]*\n- bs: (-?\d+)', log)}
    fails = sorted(set(re.findall(r'F:(\w+):(\w+):(-?\d+),(-?\d+),(-?\d+)', log)))
    rows = [f'{k}:{ok.get(tuple(k.split(":")))}/{n}' for k, n in X['expect'].items()]
    verdict(all(ok.get(tuple(k.split(':'))) == n for k, n in X['expect'].items()) and not fails, 'blocks and states: ' + ' '.join(rows) + (f' wrong e.g. {fails[:4]}' if fails else ''))
    errs = [l for l in log.splitlines() if re.search(r'\b(ERROR|WARN)\b', l) and not re.search(r'\[Scripting\] BS(PLAY|INST|BTN|RUN|DONE|MISSING)\b|No targets matched|[Tt]elemetry|Content logging', l)]
    verdict(not errs, f'server errors/warnings: {len(errs)}' + (f' e.g. {[e[:160] for e in errs[:3]]}' if errs else ''))

# ---------- 2. playing ----------
if JAVA:
    score = {(m[1], m[3]): int(m[2]) for m in re.finditer(r'(c\d+n\d+) has (-?\d+) \[(\w+)\]', log)}
    def observed(c, k, ph): return score.get((f'c{c}n{k}', f'p{ph}')), score.get((f'c{c}n{k}', 'note')), INSTS[score[(f'c{c}n{k}', 'inst')]] if (f'c{c}n{k}', 'inst') in score else None
    for ph in (1, 2):
        pr = re.findall(rf'BSPRESSED c(\d+) phase {ph}', log); rl = re.findall(rf'BSRELEASED c(\d+) phase {ph}', log)
        verdict(len(set(pr)) == len(X['copies']) and len(set(rl)) == len(X['copies']), f'press {ph}: button pressed by the arrow on {len(set(pr))} of {len(X["copies"])} copies, released on {len(set(rl))}')
else:
    play = {int(m[1]): json.loads(m[2]) for m in re.finditer(r'BSPLAY (\d) (\{.*\})', log)}
    inst = json.loads((re.findall(r'BSINST (\{.*\})', log) or ['{}'])[-1])
    btn = re.findall(r'BSBTN (c\d+) \S+ (\{.*\})', log)
    pressed = [b for b in btn if '"button_pressed_bit":true' in b[1]]
    verdict(len(pressed) == 2 * len(X['copies']), f'button pressed by the arrow: {len(pressed)} of {2 * len(X["copies"])} (copy x press)')
    notes_at = None
    if os.environ.get('LDB'):  # note pitch from the saved world: block entities (key: chunk x, z, tag 0x31)
        import leveldb, nbtlib, io
        tmp = tempfile.mkdtemp(); shutil.copytree(os.environ['LDB'], f'{tmp}/db')
        db = leveldb.LevelDB(f'{tmp}/db'); notes_at = {}
        for k, v in db.iterate():
            if len(k) == 9 and k[8] == 0x31:
                f = io.BytesIO(v)
                while f.tell() < len(v):
                    t = nbtlib.File.parse(f, byteorder='little')
                    if str(t.get('id')) == 'Music': notes_at[(int(t['x']), int(t['y']), int(t['z']))] = int(t['note'])
        db.close()
        print(f'world block entities read: {len(notes_at)} note blocks')
    INAME = {'bassattack': 'bass', 'bd': 'basedrum', 'bass_drum': 'basedrum', 'basedrum': 'basedrum', 'hihat': 'hat', 'hat': 'hat', 'chimes': 'chime', 'iron_xylophone': 'iron_xylophone', 'cowbell': 'cow_bell', 'cow_bell': 'cow_bell'}
    def norm(s):
        if s is None: return None
        s = s.lower().replace('minecraft:', '').removeprefix('note.'); return INAME.get(s, s)
    def observed(c, k, ph):
        key = f'c{c}n{k}'; t = play.get(ph, {}).get(key)
        n = X['copies'][c]['notes'][k]
        return t, (notes_at.get(tuple(n['pos'])) if notes_at is not None else None), norm(inst.get(key))

for c, cp in enumerate(X['copies']):
    want, fam = expected(cp['case'])
    first = None
    for ph in (1, 2):
        obs = [(observed(c, k, ph), n) for k, n in enumerate(cp['notes'])]
        times = [o[0][0] for o in obs if o[0][0] is not None]
        if len(times) < len(obs):
            verdict(False, f'{cp["case"]} {cp["spot"]} press {ph}: only {len(times)} of {len(obs)} note blocks played'); continue
        t0 = min(times)
        offgrid = [o for o in obs if (o[0][0] - t0) % 2]
        got, wrong_inst, pitchless = Counter(), [], 0
        for (t, note, ins), n in obs:
            rel = (t - t0) // 2
            if ins is None: ins = n['inst']; pitchless += 1  # no game reading: counts as unproven
            if note is None: note = n['note']; pitchless += 1
            if ins in ('basedrum', 'snare', 'hat'): got[(rel, 'drum:' + ins)] += 1
            else:
                got[(rel, BASE[ins] + note)] += 1
                if (rel, BASE[ins] + note) in fam and ins not in fam[(rel, BASE[ins] + note)]: wrong_inst.append((rel, ins))
        missing, extra = want - got, got - want
        src = '' if not pitchless else f' ({pitchless} pitch/instrument values from the export, not the game)'
        verdict(not missing and not extra and not offgrid and not wrong_inst and not pitchless,
                f'{cp["case"]} {cp["spot"]} press {ph}: {sum(got.values())} notes over {max(t for t, _ in got)} ticks vs the .mid: '
                f'missing {sorted(missing.elements())[:4]} extra {sorted(extra.elements())[:4]} off-grid {len(offgrid)} wrong-instrument {wrong_inst[:3]}{src}')
        rel = sorted((o[0][0] - t0, i) for i, o in enumerate(obs))
        if first is None: first = rel
        elif ph == 2: verdict(rel == first, f'{cp["case"]} {cp["spot"]}: second press plays exactly like the first')
print('GAME PASS' if allpass else 'GAME FAIL')
sys.exit(0 if allpass else 1)
