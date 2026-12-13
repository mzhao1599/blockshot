# Independent check of the map-art datapack (nbtlib + zipfile, no project code).
# For several runner positions (negative, on tile edges) it runs place.mcfunction the way the game does
# (scoreboard floor division, /place template at the snapped marker), rebuilds the world, then draws the
# map the way the game's MapItem.update does at scale 0: top block per column, its map color from the game
# (tools/mapcolors/mapcolors.json), shade from height vs the block one north (+-0.2 parity term, +-0.6 cut).
# The drawn bytes must equal the map bytes mapart.js predicted, for every map tile of the build.
# usage: python check_mapart.py <outdir> <mapcolors.json> [case ...]
import gzip, io, json, math, re, sys, zipfile, nbtlib

d, colors_file = sys.argv[1], sys.argv[2]
BLOCK_COLOR = json.load(open(colors_file))['blocks']
fails = []

def ok(cond, msg):
    if not cond: fails.append(msg)
    return cond

def run_place(z, slug, fn, st, pos):
    """Run <slug>/snap then <slug>/put as a marker summoned at pos (what the game does once the area is
    loaded). Returns ({(x,y,z): block id}, forceloaded chunks, chunks the wait function checks)."""
    sc, marker, world, forced, checked = {'#128': 128}, list(pos), {}, set(), set()
    lines = [l for n in ('snap', 'put') for l in z.read(f'data/blockshot/{fn}/{slug}/{n}.mcfunction').decode().splitlines()]
    mx = lambda: (math.floor(marker[0]), math.floor(marker[2]))
    wait = z.read(f'data/blockshot/{fn}/{slug}/wait.mcfunction').decode()
    for line in lines:
        if m := re.fullmatch(r'execute store result score (#\w+) bs_map run data get entity @s Pos\[(\d)\]', line):
            sc[m[1]] = math.floor(marker[int(m[2])])
        elif m := re.fullmatch(r'scoreboard players (add|remove) (#\w+) bs_map (-?\d+)', line):
            sc[m[2]] = sc.get(m[2], 0) + int(m[3]) * (1 if m[1] == 'add' else -1)
        elif m := re.fullmatch(r'scoreboard players operation (#\w+) bs_map (/=|\*=) (#\w+) bs_map', line):
            sc[m[1]] = sc[m[1]] // sc[m[3]] if m[2] == '/=' else sc[m[1]] * sc[m[3]]  # Python // = floorDiv
        elif m := re.fullmatch(r'execute store result entity @s Pos\[(\d)\] double 1 run scoreboard players get (#\w+) bs_map', line):
            marker[int(m[1])] = float(sc[m[2]])
        elif m := re.fullmatch(r'execute at @s run place template blockshot:(\S+) ~(-?\d+) ~(-?\d+) ~(-?\d+)', line):
            t = nbtlib.File.parse(io.BytesIO(gzip.decompress(z.read(f'data/blockshot/{st}/{m[1]}.nbt'))))
            ok(max(int(v) for v in t['size']) <= 48, 'tile size')
            pal = [str(p['Name']).replace('minecraft:', '') for p in t['palette']]
            base = [math.floor(marker[0]) + int(m[2]), math.floor(marker[1]) + int(m[3]), math.floor(marker[2]) + int(m[4])]
            for b in t['blocks']:
                x, y, zz = (int(v) for v in b['pos']); key = (base[0] + x, base[1] + y, base[2] + zz)
                ok(key not in world, f'overlap {key}'); world[key] = pal[int(b['state'])]
        elif m := re.fullmatch(r'execute at @s run forceload add ~(-?\d+) ~(-?\d+) ~(-?\d+) ~(-?\d+)', line):
            x0, z0 = mx(); a, b, c, e = (int(v) for v in m.groups())
            ok(((c - a) // 16 + 2) * ((e - b) // 16 + 2) <= 256, 'forceload over 256 chunks')
            forced |= {(cx, cz) for cx in range((x0 + a) >> 4, ((x0 + c) >> 4) + 1) for cz in range((z0 + b) >> 4, ((z0 + e) >> 4) + 1)}
        elif line.startswith(('scoreboard players operation #x2', 'scoreboard players operation #z2', 'scoreboard players add #x2', 'scoreboard players add #z2', 'tellraw', 'function blockshot:')) or not line: pass
        else: ok(False, f'unknown line {line}')
    x0, z0 = mx()
    checked = {((x0 + int(a)) >> 4, (z0 + int(b)) >> 4) for a, b in re.findall(r'if loaded ~(-?\d+) ~ ~(-?\d+)', wait)}
    ok(f'function blockshot:{slug}/put' in wait, 'wait calls put')
    return world, forced, checked

def draw_map(world, cx, cz):
    """MapItem.update at scale 0 for the map whose top-left is (cx, cz): bytes[x + z*128]."""
    top = {}
    for (x, y, z), b in world.items():
        if (x, z) not in top or y > top[(x, z)][0]: top[(x, z)] = (y, b)
    out = bytearray(128 * 128)
    for px in range(128):
        prev = None
        for pz in range(-1, 128):
            col = top.get((cx + px, cz + pz))
            if not ok(col is not None, f'empty column {(cx + px, cz + pz)}'): return out
            h = col[0] + 1
            if pz >= 0:
                e = (h - prev) * 4.0 / 4 + ((px + pz & 1) - 0.5) * 0.4
                shade = 2 if e > 0.6 else 0 if e < -0.6 else 1
                out[px + pz * 128] = BLOCK_COLOR[col[1]] * 4 + shade
            prev = h
    return out

def check(case):
    exp = json.load(open(f'{d}/{case}.json')); slug = exp['slug']; tx, ty = exp['tiles']; w = 128 * tx
    want_map = exp['map']; z = zipfile.ZipFile(f'{d}/{case}.mapart.zip'); ok(z.testzip() is None, f'{case} crc')
    meta = json.loads(z.read('pack.mcmeta'))['pack']; ok(meta['pack_format'] == 15 and meta['max_format'] >= 121, f'{case} mcmeta')
    for fn, st in (('functions', 'structures'), ('function', 'structure')):
        main = z.read(f'data/blockshot/{fn}/{slug}.mcfunction').decode()
        ok(f'function blockshot:{slug}/snap' in main and f'schedule function blockshot:{slug}/wait' in main, f'{case} main calls snap + wait')
        # runner spots: inside, exactly on a tile's first block, on its last block, negative, fractional
        for pos in [(0.5, -60.0, 0.5), (-64.0, 70.0, -64.0), (63.99, 5.0, 63.99), (-65.0, -60.0, 191.5), (-1000.3, 64.0, -1300.7)]:
            world, forced, checked = run_place(z, slug, fn, st, pos)
            used = {(x >> 4, zz >> 4) for x, _, zz in world}
            ok(used <= forced and used <= checked, f'{case} chunks: {len(used - forced)} not forceloaded, {len(used - checked)} not checked before placing')
            cx = math.floor((pos[0] + 64) / 128) * 128 - 64; cz = math.floor((pos[2] + 64) / 128) * 128 - 64  # MapItemSavedData.createFresh
            fy = math.floor(pos[1])
            ok(min(k[1] for k in world) == fy, f'{case} bottom at feet {pos}')
            ok(len(world) == len(exp['vox']) and all(world.get((cx + x, fy + y, cz - 1 + zz)) == bid for x, y, zz, bid, _ in exp['vox']), f'{case} {fn} blocks at {pos}')
            for j in range(ty):
                for i in range(tx):
                    got = draw_map(world, cx + 128 * i, cz + 128 * j)
                    want = bytes(want_map[(j * 128 + pz) * w + i * 128 + px] for pz in range(128) for px in range(128))
                    diff = sum(a != b for a, b in zip(got, want))
                    ok(diff == 0, f'{case} {fn} map ({i},{j}) at {pos}: {diff} of 16384 pixels differ')
            if fn == 'function': break  # one runner spot is enough for the old folder copy
    shades = {v & 3 for v in want_map}
    return f'{case:9s} size {exp["size"]} maps {tx}x{ty} shades {sorted(shades)} height {exp["size"][1]}'

for case in sys.argv[3:] or ['mapflat', 'mapstair', 'map2x2']:
    before = len(fails); info = check(case)
    print(info, '->', 'PASS' if len(fails) == before else 'FAIL')
for f in fails[:20]: print('  FAIL', f)
print('ALL PASS' if not fails else f'{len(fails)} failures'); sys.exit(1 if fails else 0)
