# Server-console commands for the real-game test. For each case it places the build 5 ways (console with no
# player = facing north, and as a marker entity facing n/s/e/w through the pack's own dispatcher), then checks
# every expected block with `execute if block`. Expected spots come from the spec, not from the exporter:
# front toward the facing, image left on the left, 2 blocks ahead, centred, bottom at the feet.
# usage: python game_cmds.py <outdir> <case>... > cmds.txt ; prints "EXPECT <n>" to stderr
import json, sys

GAP, Y = 2, -60  # superflat: grass top at -61, feet at -60
CW = ['north', 'east', 'south', 'west']
FACE = {'n': ((0, -1), (1, 0), 180), 's': ((0, 1), (-1, 0), 0), 'e': ((1, 0), (0, 1), -90), 'w': ((-1, 0), (0, -1), 90)}
d, cases = sys.argv[1], sys.argv[2:]
out, expect = ['scoreboard objectives add bs dummy', 'scoreboard players set ok bs 0', 'scoreboard players set bad bs 0'], 0
load, place, check, signs, late, scores = [], [], [], [], [], []
for ci, case in enumerate(cases):
    exp = json.load(open(f'{d}/{case}.json')); sx, sy, sz = exp['size']; slug = exp['slug']
    # w11-museum: the museum loads its own area, so only the placing spot's chunk is loaded (far from spawn) until it is done
    museum = 'signs' in exp
    if museum:
        out += ['scoreboard objectives add bs_museum dummy', f'scoreboard players set {slug}_placed bs_museum 0', f'scoreboard players set {slug}_failed bs_museum 0']
        scores += [f'scoreboard players get {slug}_placed bs_museum', f'scoreboard players get {slug}_failed bs_museum']
        print(f'MUSEUM {slug} 5', file=sys.stderr)
    for si, spot in enumerate(['console', 'n', 's', 'e', 'w']):
        # w5b-infra: spots far enough apart that a long build facing e (from X) and the next spot's facing w never overlap
        X, Z = si * (400 if museum else max(200, 2 * (GAP + max(sx, sz)) + 40)), ci * 400 + (5000 if museum else 0)  # museum: its forceload box (~200 wide) must not share a chunk with the next spot's, as each run un-forceloads its own
        fc = 'n' if spot == 'console' else spot
        (fx, fz), (rx, rz), yaw = FACE[fc]
        want = {}
        for x, y, z, jn, bn, jp, bp in exp['vox']:
            fwd, lat = GAP + (sz - 1 - z), x - sx // 2
            if 'axis' in jp and fc in 'ew':  # /place turns x/z axes a quarter turn
                jp = {**jp, 'axis': {'x': 'z', 'z': 'x'}.get(jp['axis'], jp['axis'])}
            if 'rotation' in jp:  # w11-museum: a standing sign turns with the build
                jp = {**jp, 'rotation': str((int(jp['rotation']) + {'n': 0, 's': 8, 'e': 4, 'w': 12}[fc]) % 16)}
            if 'facing' in jp:  # w9-halfblocks: and turns stairs: facing the player n/e/s/w = 0..3 quarter turns clockwise
                jp = {**jp, 'facing': CW[(CW.index(jp['facing']) + 'nesw'.index(fc)) % 4]}
            props = ','.join(f'{k}={v}' for k, v in jp.items())
            want[(X + fx * fwd + rx * lat, Y + y, Z + fz * fwd + rz * lat)] = jn + (f'[{props}]' if props else '')
        xs = [p[0] for p in want]; zs = [p[2] for p in want]
        x0, x1, z0, z1 = min(xs) - 16, max(xs) + 16, min(zs) - 16, max(zs) + 16
        if museum: load.append(f'forceload add {X} {Z}'); late.append(f'forceload add {x0} {z0} {x1} {z1}')
        else: load.append(f'forceload add {x0} {z0} {x1} {z1}')
        if exp['clearAir']:  # box full of stone first, so written air must clear it
            corners = [(X + fx * (GAP + a) + rx * (b - sx // 2), Z + fz * (GAP + a) + rz * (b - sx // 2)) for a in (0, sz - 1) for b in (0, sx - 1)]
            bx0, bx1 = min(c[0] for c in corners), max(c[0] for c in corners); bz0, bz1 = min(c[1] for c in corners), max(c[1] for c in corners)
            place.append(f'fill {bx0} {Y} {bz0} {bx1} {Y + sy - 1} {bz1} minecraft:stone')
            for x in range(bx0, bx1 + 1):
                for z in range(bz0, bz1 + 1):
                    for y in range(Y, Y + sy):
                        want.setdefault((x, y, z), 'minecraft:air')
        if spot == 'console':
            place.append(f'execute positioned {X} {Y} {Z} run function blockshot:{slug}')
        else:
            place.append(f'summon minecraft:marker {X} {Y} {Z} {{Tags:["bs_t"],Rotation:[{yaw}f,0f]}}')
            place.append(f'execute as @e[type=minecraft:marker,tag=bs_t] at @s run function blockshot:{slug}')
            place.append('kill @e[type=minecraft:marker,tag=bs_t]')
        for (x, y, z), name in want.items():
            check.append(f'execute if block {x} {y} {z} {name} run scoreboard players add ok bs 1')
            check.append(f'execute unless block {x} {y} {z} {name} run say BSFAIL {case} {spot} {x} {y} {z} {name}')
        expect += len(want)
        for x, y, z, title, lines in exp.get('signs', []):  # w11-museum: read each sign's text back
            fwd, lat = GAP + (sz - 1 - z), x - sx // 2; p = (X + fx * fwd + rx * lat, Y + y, Z + fz * fwd + rz * lat)
            signs.append(f'data get block {p[0]} {p[1]} {p[2]} front_text')
            print(f'SIGN {p[0]} {p[1]} {p[2]} ' + json.dumps(lines), file=sys.stderr)
# Physical probe (where the half really is, not just the state's name): armor stands dropped on the high and
# low quarter of lone oak stairs (each facing, upright) and on slabs; a stand on a low part stands 0.5 up, so the
# block under the stair is 0.75 below its feet; on a high part the stair itself is. Small stands (0.25 wide) clear the step edge; a full one (0.5) touched it and once landed on the high part.
PX, PZ = -100, -100
load.append(f'forceload add {PX - 16} {PZ - 16} {PX + 40} {PZ + 16}')
for k, (block, parts) in enumerate([(f'oak_stairs[facing={f},half=bottom]', [(dx * 0.25, dz * 0.25, True), (-dx * 0.25, -dz * 0.25, False)])
                                    for f, (dx, dz) in zip(CW, [(0, -1), (1, 0), (0, 1), (-1, 0)])]
                                   + [('oak_stairs[facing=north,half=top]', [(0, 0.25, True), (0, -0.25, True)]),
                                      ('oak_slab[type=bottom]', [(0, 0, False)]), ('oak_slab[type=top]', [(0, 0, True)])]):
    x = PX + 3 * k
    place.append(f'setblock {x} {Y} {PZ} minecraft:{block}')
    for j, (ox, oz, high) in enumerate(parts):
        tag = f'bsp{k}_{j}'
        place.append(f'summon minecraft:armor_stand {x + 0.5 + ox} {Y + 1.5} {PZ + 0.5 + oz} {{Tags:["{tag}"],Invisible:1b,Small:1b}}')
        # high: the half block itself is 0.75 below the feet; low: something else is (grass, or dirt once the
        # half block's shade turns the grass under it to dirt on a random tick)
        me, other = ('if', 'unless') if high else ('unless', 'if')
        check.append(f'execute as @e[type=minecraft:armor_stand,tag={tag}] at @s {me} block ~ ~-0.75 ~ minecraft:{block.split("[")[0]} run scoreboard players add ok bs 1')
        check.append(f'execute as @e[type=minecraft:armor_stand,tag={tag}] at @s {other} block ~ ~-0.75 ~ minecraft:{block.split("[")[0]} run say BSFAIL probe {block} {"high" if high else "low"} part')
        check.append(f'data get entity @e[type=minecraft:armor_stand,tag={tag},limit=1] Pos')  # where it came to rest, in the log
        expect += 1
# forceloaded chunks load over the next ticks: the shell pauses at each #WAIT
print('\n'.join(out + load)); print('#WAIT'); print('\n'.join(place)); print('#WAIT'); print('\n'.join(late)); print('#WAIT'); print('\n'.join(check + signs + scores + ['scoreboard players get ok bs', 'say BSDONE']))
print(f'EXPECT {expect}', file=sys.stderr)
