# Independent readers: litemapy for .litematic, nbtlib for .schem. Compares every voxel with t.json.
import json, sys, nbtlib
from litemapy import Schematic
d = sys.argv[1]; exp = json.load(open(d + '/t.json'))
want = {(x, y, z): n for x, y, z, n in exp['vox']}
s = Schematic.load(d + '/t.litematic'); r = list(s.regions.values())[0]
got = {}
for x in r.xrange():
    for y in r.yrange():
        for z in r.zrange():
            b = r[x, y, z].to_block_state_identifier()
            if b != 'minecraft:air': got[(x, y, z)] = b
print('litematic size', r.width, r.height, r.length, 'blocks', len(got), 'match', got == want)
f = nbtlib.load(d + '/t.schem'); root = f if 'Width' in f else f['Schematic']
W, H, L = int(root['Width']), int(root['Height']), int(root['Length'])
inv = {int(v): k for k, v in root['Palette'].items()}
data = [b & 0xff for b in root['BlockData']]; vals = []; i = 0
while i < len(data):
    v = 0; s_ = 0
    while True:
        b = data[i]; i += 1; v |= (b & 0x7f) << s_; s_ += 7
        if not b & 0x80: break
    vals.append(v)
got2 = {}
for idx, v in enumerate(vals):
    if inv[v] != 'minecraft:air':
        x = idx % W; z = (idx // W) % L; y = idx // (W * L); got2[(x, y, z)] = inv[v]
print('schem size', W, H, L, 'blocks', len(got2), 'match', got2 == want)
