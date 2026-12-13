# Commands + check pack for the note-block machine real-game tests (test/game-redstone-java.sh, -bedrock.sh).
# Each case is placed 5 ways (console = facing north, and an entity facing n/s/e/w running the pack's own function).
# Every cell is checked by name and state at the spot the spec gives (front toward the facing, 2 blocks ahead,
# centred, feet level) with the states turned by hand here, not by the exporter. Then three copies are PLAYED by a
# real button press (an arrow dropped onto the wooden button), twice; each tick a sampler records the first tick
# every note block is powered. Java also reads each played note block's note and instrument from the game.
# usage: python redstone_cmds.py java|bedrock <exports dir> <check pack dir> > cmds.txt   (writes <exports>/expect.json)
import json, os, sys

ed, d, pack = sys.argv[1], sys.argv[2], sys.argv[3]
JAVA = ed == 'java'
GAP, Y = 2, -60
FACE = {'n': ((0, -1), (1, 0), 180), 's': ((0, 1), (-1, 0), 0), 'e': ((1, 0), (0, 1), -90), 'w': ((-1, 0), (0, -1), 90)}
SPOTS = ['console', 'n', 's', 'e', 'w']
PLAY = [('edge', 'console'), ('edge', 'e'), ('ode', 'console')]
CW = ['north', 'east', 'south', 'west']
QUARTERS = {'n': 0, 'e': 1, 's': 2, 'w': 3}
BED_DIR = {'south': 0, 'west': 1, 'north': 2, 'east': 3}
INSTS = ['harp', 'basedrum', 'snare', 'hat', 'bass', 'flute', 'bell', 'guitar', 'chime', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'bit', 'banjo', 'pling']
cases = ['edge', 'ode']

def turned(name, fc):
    return CW[(CW.index(name) + QUARTERS[fc]) % 4]

def java_state(jn, jp, fc):
    jp = dict(jp)
    if 'facing' in jp: jp['facing'] = turned(jp['facing'], fc)          # repeater input side, button
    if 'rotation' in jp: jp['rotation'] = str((int(jp['rotation']) + 4 * QUARTERS[fc]) % 16)  # sign
    return jn + ('[' + ','.join(f'{k}={v}' for k, v in jp.items()) + ']' if jp else '')

def bedrock_state(bn, bp, kind, fc):
    bp = dict(bp)
    if kind == 'repeater':
        w = turned(bp['minecraft:cardinal_direction'], fc)
        bp['minecraft:cardinal_direction'] = w; bp['direction'] = BED_DIR[w]
    if kind == 'sign': bp['ground_sign_direction'] = (bp['ground_sign_direction'] + 4 * QUARTERS[fc]) % 16
    f = lambda v: ('true' if v else 'false') if isinstance(v, bool) else str(v) if isinstance(v, int) else f'"{v}"'
    return bn + (' [' + ','.join(f'"{k}"={f(v)}' for k, v in bp.items()) + ']' if bp else '')

def world(exp, X, Z, fc, x, y, z):
    sx, sy, sz = exp['size']; (fx, fz), (rx, rz), _ = FACE[fc]
    fwd, lat = GAP + (sz - 1 - z), x - sx // 2
    return (X + fx * fwd + rx * lat, Y + y, Z + fz * fwd + rz * lat)

os.makedirs(pack, exist_ok=True)
fdir = f'{pack}/data/bscheck/function' if JAVA else f'{pack}/functions/bscheck'
os.makedirs(fdir, exist_ok=True)
if JAVA:
    os.makedirs(f'{pack}/data/bscheck/functions', exist_ok=True)
    json.dump({'pack': {'description': 'test checks', 'pack_format': 15, 'supported_formats': {'min_inclusive': 15, 'max_inclusive': 129}, 'min_format': 15, 'max_format': 129}}, open(f'{pack}/pack.mcmeta', 'w'))
    for t in ('function', 'functions'):
        os.makedirs(f'{pack}/data/minecraft/tags/{t}', exist_ok=True)
        json.dump({'values': ['bscheck:tick']}, open(f'{pack}/data/minecraft/tags/{t}/tick.json', 'w'))

def write_fn(name, lines):
    for sub in (['function', 'functions'] if JAVA else [None]):
        p = f'{pack}/data/bscheck/{sub}/{name}.mcfunction' if JAVA else f'{fdir}/{name}.mcfunction'
        open(p, 'w').write('\n'.join(lines) + '\n')

out = ['scoreboard objectives add bs dummy']
if JAVA: out += ['scoreboard objectives add p1 dummy', 'scoreboard objectives add p2 dummy', 'scoreboard objectives add note dummy', 'scoreboard objectives add inst dummy']
else: out += ['gamerule maxcommandchainlength 1000000', 'gamerule domobspawning false', 'gamerule randomtickspeed 0']
areas, prep, place, check, expect, copies = [], [], [], [], {}, []
for ci, case in enumerate(cases):
    exp = json.load(open(f'{d}/{case}.json')); slug = exp['slug']
    for si, spot in enumerate(SPOTS):
        X, Z = si * 100, ci * 120
        fc = 'n' if spot == 'console' else spot
        want = {}
        notes = []
        for x, y, z, jn, jp, bn, bp, kind, note in exp['cells']:
            p = world(exp, X, Z, fc, x, y, z)
            want[p] = java_state(jn, jp, fc) if JAVA else bedrock_state(bn, bp, kind, fc)
            if kind == 'note': notes.append({'pos': p, 'cell': [x, y, z], 'inst': jp['instrument'], 'note': int(jp['note'])})
        xs = [p[0] for p in want]; zs = [p[2] for p in want]
        box = (min(xs) - 2, min(zs) - 2, max(xs) + 2, max(zs) + 2)
        if JAVA: areas.append(f'forceload add {box[0]} {box[1]} {box[2]} {box[3]}')
        else: areas.append((f'tickingarea add {box[0]} {Y} {box[1]} {box[2]} {Y} {box[3]} bs{ci}{si}', f'bs{ci}{si}'))
        if spot == 'console':
            place.append(f'execute positioned {X} {Y} {Z} run function blockshot:{slug}' if JAVA else f'execute positioned {X} {Y} {Z} run function blockshot/{slug}')
        elif JAVA:
            place += [f'summon minecraft:marker {X} {Y} {Z} {{Tags:["bs_t"],Rotation:[{FACE[fc][2]}f,0f]}}',
                      f'execute as @e[type=minecraft:marker,tag=bs_t] at @s run function blockshot:{slug}', 'kill @e[type=minecraft:marker,tag=bs_t]']
        else:
            prep.append(f'summon armor_stand {X} {Y} {Z} {FACE[fc][2]} 0 minecraft:entity_spawned bs_{case}_{spot}')
            place += [f'execute as @e[type=armor_stand,name=bs_{case}_{spot}] run tp @s {X} {Y} {Z} {FACE[fc][2]} 0',
                      f'execute as @e[type=armor_stand,name=bs_{case}_{spot}] at @s run function blockshot/{slug}', f'kill @e[type=armor_stand,name=bs_{case}_{spot}]']
        lines = []
        for (x, y, z), name in want.items():
            if JAVA:
                lines.append(f'execute if block {x} {y} {z} {name} run scoreboard players add ok bs 1')
                lines.append(f'execute unless block {x} {y} {z} {name} run say BSFAIL {case} {spot} {x} {y} {z} {name}')
            else:
                lines.append(f'execute if block {x} {y} {z} {name} run scoreboard players add "ok:{case}:{spot}" bs 1')
                lines.append(f'execute unless block {x} {y} {z} {name} run scoreboard players set "F:{case}:{spot}:{x},{y},{z}" bs 1')
        for k in range(0, len(lines), 4000):
            write_fn(f'check_{case}_{spot}_{k // 4000}', lines[k:k + 4000]); check.append(f'function bscheck:check_{case}_{spot}_{k // 4000}' if JAVA else f'function bscheck/check_{case}_{spot}_{k // 4000}')
        if not JAVA: check.append(f'scoreboard players add "ok:{case}:{spot}" bs 0')
        expect[f'{case}:{spot}'] = len(want)
        if (case, spot) in PLAY:
            c = len(copies)
            copies.append({'case': case, 'spot': spot, 'button': world(exp, X, Z, fc, exp['button']['x'], exp['button']['y'], exp['button']['z']),
                           'notes': [dict(n, key=f'c{c}n{k}') for k, n in enumerate(notes)]})

if JAVA:
    write_fn('tick', ['execute if score run bs matches 1 run function bscheck:sample1', 'execute if score run bs matches 2 run function bscheck:sample2'])
    for ph in (1, 2):
        s = ['scoreboard players add T bs 1']
        for c in copies:
            for n in c['notes']:
                x, y, z = n['pos']
                s.append(f'execute if block {x} {y} {z} minecraft:note_block[powered=true] unless score {n["key"]} p{ph} matches -2147483648.. run scoreboard players operation {n["key"]} p{ph} = T bs')
        write_fn(f'sample{ph}', s)
    rd = []  # the game's own note and instrument of every played note block
    for c in copies:
        for n in c['notes']:
            x, y, z = n['pos']
            rd += [f'execute if block {x} {y} {z} minecraft:note_block[note={k}] run scoreboard players set {n["key"]} note {k}' for k in range(25)]
            rd += [f'execute if block {x} {y} {z} minecraft:note_block[instrument={v}] run scoreboard players set {n["key"]} inst {k}' for k, v in enumerate(INSTS)]
    write_fn('readnotes', rd)
else:
    # Script API module: records the first tick each played note block reports redstone power, per press, and at the
    # end prints the instrument the game gives the block under each note block (BlockInstrumentComponent).
    man = {'format_version': 2, 'header': {'name': 'Blockshot song checks', 'description': 'test only', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b1301', 'version': [1, 0, 0], 'min_engine_version': [1, 21, 0]},
           'modules': [{'type': 'data', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b1302', 'version': [1, 0, 0]},
                       {'type': 'script', 'language': 'javascript', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b1303', 'version': [1, 0, 0], 'entry': 'scripts/main.js'}],
           'dependencies': [{'module_name': '@minecraft/server', 'version': '2.0.0'}]}
    json.dump(man, open(f'{pack}/manifest.json', 'w'), indent=2)
    os.makedirs(f'{pack}/scripts', exist_ok=True)
    pts = [[n['key'], *n['pos']] for c in copies for n in c['notes']]
    btns = [[f'c{k}', *c['button']] for k, c in enumerate(copies)]
    open(f'{pack}/scripts/main.js', 'w').write('''import { system, world } from '@minecraft/server';
const PTS = %s, BTN = %s;
let run = 0; const got = { 1: {}, 2: {} }; let missing = 0;
const dim = () => world.getDimension('overworld');
system.runInterval(() => {
  if (!run) return;
  for (const [k, x, y, z] of PTS) {
    if (got[run][k] !== undefined) continue;
    const b = dim().getBlock({ x, y, z });
    if (!b) { missing++; continue; }
    if (b.getRedstonePower() > 0) got[run][k] = system.currentTick;
  }
}, 1);
system.afterEvents.scriptEventReceive.subscribe(e => {
  try {
    if (e.id === 'bs:run') { run = +e.message; console.warn(`BSRUN ${run} at ${system.currentTick}`); }
    if (e.id === 'bs:btn') for (const [k, x, y, z] of BTN) { const b = dim().getBlock({ x, y, z }); console.warn(`BSBTN ${k} ${b?.typeId} ${JSON.stringify(b?.permutation.getAllStates())}`); }
    if (e.id === 'bs:dump') {
      for (const ph of [1, 2]) console.warn(`BSPLAY ${ph} ${JSON.stringify(got[ph])}`);
      const ins = {};
      for (const [k, x, y, z] of PTS) { const b = dim().getBlock({ x, y: y - 1, z }); ins[k] = b?.getComponent('minecraft:instrument_sound')?.getInstrumentName('Up') ?? null; // the face of the block below that touches the note block }
      console.warn(`BSINST ${JSON.stringify(ins)}`);
      console.warn(`BSMISSING ${missing}`);
    }
    if (e.id === 'bs:done') console.warn('BSDONE');
  } catch (x) { console.warn('BSERR ' + x); }
});
''' % (json.dumps(pts), json.dumps(btns)))

def press(c, sub=''):
    x, y, z = c['button']
    return f'summon minecraft:arrow {x + 0.5} {y + 1.2} {z + 0.5} {{Motion:[0.0,-0.4,0.0]}}' if JAVA else f'summon arrow {x + 0.5} {y + 1.5} {z + 0.5}'

if JAVA:
    out += areas + ['#WAIT 10'] + place + ['#WAIT 5'] + check + ['scoreboard players get ok bs']
else:
    out += [a for a, _ in areas] + ['#WAIT 15'] + prep + ['#WAIT 3'] + place + ['#WAIT 8'] + check
    out += ['scoreboard players list *']
longest = max(json.load(open(f'{d}/{c}.json'))['events'][-1]['tick'] for c in cases) / 10 + 8
for ph in (1, 2):
    out += ['scoreboard players set run bs %d' % ph if JAVA else f'scriptevent bs:run {ph}']
    out += [press(c) for c in copies] + ['#WAIT 2', 'scriptevent bs:btn x' if not JAVA else '']
    if JAVA: out += [f'execute if block {c["button"][0]} {c["button"][1]} {c["button"][2]} minecraft:oak_button[powered=true] run say BSPRESSED c{k} phase {ph}' for k, c in enumerate(copies)]
    out += [f'#WAIT {int(longest)}', 'kill @e[type=minecraft:arrow]' if JAVA else 'kill @e[type=arrow]', f'#WAIT {int(longest)}']  # release; let the off pulse run the whole line
    if JAVA: out += [f'execute if block {c["button"][0]} {c["button"][1]} {c["button"][2]} minecraft:oak_button[powered=false] run say BSRELEASED c{k} phase {ph}' for k, c in enumerate(copies)]
if JAVA:
    out += ['scoreboard players set run bs 0', 'function bscheck:readnotes', '#WAIT 2']
    for c in copies:
        for n in c['notes']: out += [f'scoreboard players get {n["key"]} {o}' for o in ('p1', 'p2', 'note', 'inst')]
    out += ['say BSDONE']
else:
    out += ['scriptevent bs:run 0', 'scriptevent bs:dump x', '#WAIT 3', 'scriptevent bs:done x']
print('\n'.join(l for l in out if l))
json.dump({'edition': ed, 'expect': expect, 'copies': copies, 'Y': Y}, open(f'{d}/expect.json', 'w'))
