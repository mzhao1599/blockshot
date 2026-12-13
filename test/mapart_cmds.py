# Server-console commands for the map-art game test. Places each map-art build by running its own
# /function from a runner spot (console `execute positioned`, so the pack's tile snapping is what aligns
# it). Only the runner's own chunk is loaded first, like a player standing there: the pack must load the
# rest of the map area itself (forceload + wait). Then it checks every block with `execute if block` at the spot the map grid says (tile corner from
# MapItemSavedData.createFresh: -64 + 128*floor((v+64)/128)), then places a 1-block-shifted copy for the
# negative control. Then the bot makes one map per tile (#BOT lines: tile centre, height).
# usage: python mapart_cmds.py <exportdir> > cmds.txt ; prints "EXPECT <n>" and tile list to stderr
import json, math, sys, zipfile, re
d = sys.argv[1]
RUNS = [('mapflat', (63.9, -60, -1000.5)), ('mapstair', (64.0, -60, -961.0)), ('map2x2', (-65.0, -60, -1500.0))]
NEG = ('mapstair', 192, -1088)  # shifted copy: tile x 192..319, z -1088..-961, placed one block east
start = lambda v: math.floor((v + 64) / 128) * 128 - 64
load, place, check, tiles, expect, runner = [], [], [], [], 0, []
def forceload(x0, z0, tx, ty):
    for j in range(ty):
        for i in range(tx):
            load.append(f'forceload add {x0 + 128 * i} {z0 + 128 * j - 1} {x0 + 128 * i + 127} {z0 + 128 * j + 127}')
for case, (x, y, z) in RUNS:
    exp = json.load(open(f'{d}/{case}.json')); tx, ty = exp['tiles']; cx, cz = start(x), start(z)
    forceload(cx, cz, tx, ty)  # for the checks, after placing
    runner.append(f'forceload add {math.floor(x)} {math.floor(z)}')
    place.append(f'execute positioned {x} {y} {z} run function blockshot:{exp["slug"]}')
    for vx, vy, vz, bid, st in exp['vox']:
        p = f'{cx + vx} {y + vy} {cz - 1 + vz}'
        check.append(f'execute if block {p} {st} run scoreboard players add ok bsm 1')
        check.append(f'execute unless block {p} {st} run say BSFAIL {case} {p} {st}')
        expect += 1
    for j in range(ty):
        for i in range(tx):
            tiles.append((case, i, j, cx + 128 * i + 64, cz + 128 * j + 64, y + exp['size'][1] + 3, False))
case, cx, cz = NEG; exp = json.load(open(f'{d}/{case}.json')); runner.append(f'forceload add {cx} {cz - 1} {cx + 128} {cz + 127}')
z = zipfile.ZipFile(f'{d}/{case}.mapart.zip')
for line in z.read(f'data/blockshot/function/{exp["slug"]}/put.mcfunction').decode().splitlines():
    if m := re.fullmatch(r'execute at @s run place template (\S+) ~(-?\d+) ~(-?\d+) ~(-?\d+)', line):
        place.append(f'place template {m[1]} {cx + 1 + int(m[2])} {-60 + int(m[3])} {cz + int(m[4])}')
tiles.append((case, 0, 0, cx + 64, cz + 64, -60 + exp['size'][1] + 3, True))
print('\n'.join(['scoreboard objectives add bsm dummy', 'scoreboard players set ok bsm 0'] + runner))
print('#WAIT'); print('\n'.join(place)); print('#WAIT'); print('#WAIT'); print('forceload query')
print('\n'.join(load)); print('#WAIT')
print('\n'.join(check + ['scoreboard players get ok bsm', 'say BSMAPPLACED']))
for t in tiles: print(f'#BOT {t[3]} {t[5]} {t[4]}')
print('save-all flush'); print('say BSMAPSAVED')
print(f'EXPECT {expect}', file=sys.stderr)
json.dump(tiles, open(f'{d}/tiles.json', 'w'))
