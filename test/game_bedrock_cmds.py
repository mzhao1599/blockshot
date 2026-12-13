# Bedrock Dedicated Server commands for the real-game test of the .mcpack exports.
# For each case it loads the build 5 ways (console with no player = facing north, and as an armor stand facing
# n/s/e/w through the pack's own function), then checks every expected block. Expected spots come from the spec,
# not from the exporter: front toward the facing, image left on the left, 2 blocks ahead, centred, feet level.
# The checks live in a test behavior pack (functions run a whole file in one tick; console commands run one per
# tick): each block adds 1 to ok:<case>:<spot> or sets a fake player F:<case>:<spot>:x,y,z.
# The palette case (one of every palette block) is also checked with console /testforblock, so a wrong id shows
# up by name in the log.
# usage: python game_bedrock_cmds.py <exports dir> <check pack dir> <case>... > cmds.txt ; prints "EXPECT <case> <spot> <n>" to stderr
import json, os, shutil, sys

GAP, Y = 2, -60  # Bedrock superflat: grass top at -61, feet at -60
# facing: forward (x,z), right (x,z), yaw
FACE = {'n': ((0, -1), (1, 0), 180), 's': ((0, 1), (-1, 0), 0), 'e': ((1, 0), (0, 1), -90), 'w': ((-1, 0), (0, -1), 90)}
CW_W = [3, 0, 2, 1]  # weirdo_direction of north, east, south, west (clockwise)
SPOTS = ['console', 'n', 's', 'e', 'w', 'mcs']  # mcs: the standalone .mcstructure, /structure load, faces south
PREFILL = {'small', 'states'}  # box full of stone first: empty cells (structure void) must leave it alone
MCS = {'small', 'states', 'air', 'mural', 'ground'}  # fit in a structure block (64 x 384 x 64)
LINES_PER_FILE = 4000
d, pack, cases = sys.argv[1], sys.argv[2], sys.argv[3:]

def states(bp):
    # the states case injects made-up states (test_*) to prove pass-through; the game drops them, so don't test them
    bp = {k: v for k, v in bp.items() if not k.startswith('test_')}
    if not bp: return ''
    f = lambda v: ('true' if v else 'false') if isinstance(v, bool) else str(v) if isinstance(v, int) else f'"{v}"'
    return ' [' + ','.join(f'"{k}"={f(v)}' for k, v in bp.items()) + ']'

os.makedirs(f'{pack}/functions/bscheck', exist_ok=True)
json.dump({'format_version': 2,
           'header': {'name': 'Blockshot test checks', 'description': 'test only', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0001',
                      'version': [1, 0, 0], 'min_engine_version': [1, 21, 0]},
           'modules': [{'type': 'data', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0002', 'version': [1, 0, 0]}]},
          open(f'{pack}/manifest.json', 'w'), indent=2)

if any('signs' in json.load(open(f'{d}/{c}.json')) for c in cases):  # w11-museum: a script that prints a sign's text
    man = json.load(open(f'{pack}/manifest.json'))
    man['modules'].append({'type': 'script', 'language': 'javascript', 'uuid': '6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0003', 'version': [1, 0, 0], 'entry': 'scripts/main.js'})
    man['dependencies'] = [{'module_name': '@minecraft/server', 'version': '2.0.0'}]
    json.dump(man, open(f'{pack}/manifest.json', 'w'), indent=2)
    os.makedirs(f'{pack}/scripts', exist_ok=True)
    open(f'{pack}/scripts/main.js', 'w').write('''import { system, world } from '@minecraft/server';
system.afterEvents.scriptEventReceive.subscribe(e => {
  if (e.id !== 'bs:sign') return;
  const [x, y, z] = e.message.split(' ').map(Number), b = world.getDimension('overworld').getBlock({ x, y, z });
  const s = b?.getComponent('minecraft:sign');
  console.warn(`BSSIGN ${x} ${y} ${z} ${b?.typeId} ${JSON.stringify(s ? s.getText() : null)}`);
});
''')
out = ['scoreboard objectives add bs dummy', 'gamerule maxcommandchainlength 1000000', 'gamerule domobspawning false',
       'gamerule randomtickspeed 0']  # else grass spreads onto the palette row's dirt within a minute (real game behavior)
for ci, case in enumerate(cases):
    exp = json.load(open(f'{d}/{case}.json')); sx, sy, sz = exp['size']; slug = exp['slug']
    area, prep, place, check = [], [], [], []
    if case in MCS:
        os.makedirs(f'{pack}/structures/bscheck', exist_ok=True)
        shutil.copyfile(f'{d}/{case}.mcstructure', f'{pack}/structures/bscheck/{case}.mcstructure')
    # w11-museum: the museum loads its own area, so each spot starts with only its own chunk loaded (far from spawn),
    # spots are placed one at a time, and the whole area is loaded for checking only after placing
    museum, late = 'signs' in exp, []
    if museum:
        out += ['scoreboard objectives add bs_museum dummy', f'scoreboard players set {slug}_placed bs_museum 0', f'scoreboard players set {slug}_failed bs_museum 0']
        print(f'MUSEUM {slug} 5', file=sys.stderr)
    # (museum: the console spot faces north like spot n and shares its stand name, so it goes last; its deferred
    # placement fires on the next command, which is the harness's own clean-up below)
    for spot in (['n', 's', 'e', 'w', 'console'] if museum else SPOTS):
        si = SPOTS.index(spot)
        if spot == 'mcs' and case not in MCS: continue
        # w5b-infra: spots far enough apart that a long build facing e and the next spot's facing w never overlap (halves is 204 deep)
        X, Z = si * max(300, 2 * (GAP + max(sx, sz)) + 40), ci * 300 + (5000 if museum else 0)
        fc = 'n' if spot == 'console' else spot
        (fx, fz), (rx, rz), yaw = FACE.get(fc, FACE['s'])
        want = {}
        for x, y, z, jn, bn, jp, bp in exp['vox']:
            fwd, lat = GAP + (sz - 1 - z), x - sx // 2
            if bp.get('pillar_axis') in ('x', 'z') and fc in 'ew':  # a log on its side turns with the build
                bp = {**bp, 'pillar_axis': {'x': 'z', 'z': 'x'}[bp['pillar_axis']]}
            if 'ground_sign_direction' in bp:  # w11-museum: a standing sign turns with the build
                bp = {**bp, 'ground_sign_direction': (bp['ground_sign_direction'] + {'n': 0, 's': 8, 'e': 4, 'w': 12}[fc]) % 16}
            if 'weirdo_direction' in bp and spot != 'mcs':  # w9-halfblocks: stairs turn with it: n/e/s/w = 0..3 quarter turns clockwise
                bp = {**bp, 'weirdo_direction': CW_W[(CW_W.index(bp['weirdo_direction']) + 'nesw'.index(fc)) % 4]}
            if spot == 'mcs': want[(X + x, Y + y, Z + z)] = bn + states(bp); continue  # lower corner, no turn
            want[(X + fx * fwd + rx * lat, Y + y, Z + fz * fwd + rz * lat)] = bn + states(bp)
        # w9-halfblocks: tick the whole box the structure loads into, not just its blocks: /structure load does nothing
        # if part of the box is in an unloaded chunk (a build with empty edge columns failed this way)
        box = [(X, Z), (X + sx - 1, Z + sz - 1)] if spot == 'mcs' else [(X + fx * (GAP + a) + rx * (b - sx // 2), Z + fz * (GAP + a) + rz * (b - sx // 2)) for a in (0, sz - 1) for b in (0, sx - 1)]
        xs = [p[0] for p in want] + [X] + [c[0] for c in box]; zs = [p[2] for p in want] + [Z] + [c[1] for c in box]
        (late if museum else area).append(f'tickingarea add {min(xs) - 2} {Y} {min(zs) - 2} {max(xs) + 2} {Y} {max(zs) + 2} bs{si}')
        if museum: area.append(f'tickingarea add {X} {Y} {Z} {X} {Y} {Z} bso{si}')
        if exp['clearAir'] or case in PREFILL:  # box full of stone first: written air clears it, void leaves it
            if spot == 'mcs': corners = [(X, Z), (X + sx - 1, Z + sz - 1)]
            else: corners = [(X + fx * (GAP + a) + rx * (b - sx // 2), Z + fz * (GAP + a) + rz * (b - sx // 2)) for a in (0, sz - 1) for b in (0, sx - 1)]
            bx0, bx1 = min(c[0] for c in corners), max(c[0] for c in corners); bz0, bz1 = min(c[1] for c in corners), max(c[1] for c in corners)
            prep.append(f'fill {bx0} {Y} {bz0} {bx1} {Y + sy - 1} {bz1} minecraft:stone')
            for x in range(bx0, bx1 + 1):
                for z in range(bz0, bz1 + 1):
                    for y in range(Y, Y + sy):
                        want.setdefault((x, y, z), 'minecraft:air' if exp['clearAir'] else 'minecraft:stone')
        if spot == 'mcs':
            place.append(f'structure load bscheck:{case} {X} {Y} {Z}')
        elif spot == 'console':
            place.append(f'execute positioned {X} {Y} {Z} run function blockshot/{slug}')
        else:
            prep.append(f'summon armor_stand {X} {Y} {Z} {yaw} 0 minecraft:entity_spawned bs_{spot}')
            place.append(f'execute as @e[type=armor_stand,name=bs_{spot}] run tp @s {X} {Y} {Z} {yaw} 0')
            place.append(f'execute as @e[type=armor_stand,name=bs_{spot}] at @s run function blockshot/{slug}')
            place.append(f'kill @e[type=armor_stand,name=bs_{spot}]')
        if museum: place += ['#WAIT 20', f'say BSMUSEUM after {spot}', f'scoreboard players list {slug}_failed', f'scoreboard players list {slug}_placed']  # per-spot diagnosis
        lines = []
        for (x, y, z), name in want.items():
            lines.append(f'execute if block {x} {y} {z} {name} run scoreboard players add "ok:{case}:{spot}" bs 1')
            lines.append(f'execute unless block {x} {y} {z} {name} run scoreboard players set "F:{case}:{spot}:{x},{y},{z}" bs 1')
        for k in range(0, len(lines), LINES_PER_FILE):
            fn = f'{case}_{spot}_{k // LINES_PER_FILE}'
            open(f'{pack}/functions/bscheck/{fn}.mcfunction', 'w').write('\n'.join(lines[k:k + LINES_PER_FILE]) + '\n')
            check.append(f'function bscheck/{fn}')
        check.append(f'scoreboard players add "ok:{case}:{spot}" bs 0')
        for x, y, z, title, slines in exp.get('signs', []):  # w11-museum: the check pack's script reads the sign text
            fwd, lat = GAP + (sz - 1 - z), x - sx // 2; p = (X + fx * fwd + rx * lat, Y + y, Z + fz * fwd + rz * lat)
            check.append(f'scriptevent bs:sign {p[0]} {p[1]} {p[2]}')
            print(f'SIGN {p[0]} {p[1]} {p[2]} ' + json.dumps(slines), file=sys.stderr)
        if case == 'palette' and spot == 'console':
            check += [f'testforblock {x} {y} {z} {name}' for (x, y, z), name in want.items()]
            # test against a block that is surely wrong, so the log names what really sits there ("is Andesite")
            check += [f'testforblock {x} {y} {z} minecraft:barrier' for (x, y, z) in want]
        print(f'EXPECT {case} {spot} {len(want)}', file=sys.stderr)
    if museum: place += [f'tickingarea remove {a.split()[-1]}' for a in area] + late + ['#WAIT 10']
    out += [f'# case {case}'] + area + ['#WAIT 10'] + prep + ['#WAIT 3'] + place + ['#WAIT 5'] + check
    out += [f'tickingarea remove {a.split()[-1]}' for a in (late if museum else area)] + ['kill @e[type=armor_stand]']
# Physical probe (where the half really is, not just the state's name): armor stands dropped on the high and
# low quarter of lone oak stairs (each weirdo_direction, upright), an upside-down stair and both slabs. A stand on a
# low part stands 0.5 up, so the grass under the block is 0.75 below its feet; on a high part the block itself is.
PX, PZ = -300, -300
probe_prep, probe_check, n_probe = [], [], 0
for k, (block, parts) in enumerate([(f'oak_stairs ["weirdo_direction"={w},"upside_down_bit"=false]', [(dx * 0.25, dz * 0.25, True), (-dx * 0.25, -dz * 0.25, False)])
                                    for w, (dx, dz) in zip(CW_W, [(0, -1), (1, 0), (0, 1), (-1, 0)])]
                                   + [('oak_stairs ["weirdo_direction"=3,"upside_down_bit"=true]', [(0, 0.25, True), (0, -0.25, True)]),
                                      ('oak_slab ["minecraft:vertical_half"="bottom"]', [(0, 0, False)]), ('oak_slab ["minecraft:vertical_half"="top"]', [(0, 0, True)])]):
    x = PX + 3 * k
    probe_prep.append(f'setblock {x} {Y} {PZ} minecraft:{block}')
    for j, (ox, oz, high) in enumerate(parts):
        name = f'bsp{k}_{j}'
        probe_prep.append(f'summon armor_stand {x + 0.5 + ox} {Y + 1.5} {PZ + 0.5 + oz} 0 0 minecraft:entity_spawned {name}')
        want = 'minecraft:' + block.split(' ')[0] if high else 'minecraft:grass_block'
        probe_check.append(f'execute as @e[type=armor_stand,name={name}] at @s if block ~ ~-0.75 ~ {want} run scoreboard players add "ok:probe:phys" bs 1')
        probe_check.append(f'execute as @e[type=armor_stand,name={name}] at @s unless block ~ ~-0.75 ~ {want} run scoreboard players set "F:probe:phys:{x},{k},{j}" bs 1')
        n_probe += 1
open(f'{pack}/functions/bscheck/probe.mcfunction', 'w').write('\n'.join(probe_check) + '\n')
print(f'EXPECT probe phys {n_probe}', file=sys.stderr)
out += ['# probe', f'tickingarea add {PX - 2} {Y} {PZ - 2} {PX + 30} {Y} {PZ + 2} bsprobe', '#WAIT 10'] + probe_prep + ['#WAIT 5',
        'function bscheck/probe', 'scoreboard players add "ok:probe:phys" bs 0', 'tickingarea remove bsprobe']
out += ['scoreboard players list *', 'scoreboard players list', 'scoreboard players set BSDONE bs 1']
print('\n'.join(out))
