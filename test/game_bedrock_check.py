# Reads the BDS log of test/game-bedrock.sh and prints a verdict per case, then GAME PASS / GAME FAIL.
# usage: python game_bedrock_check.py <workdir> <case>...
import json, re, sys
W, cases = sys.argv[1], sys.argv[2:]
log = open(f'{W}/log.txt').read()
expect = {(c, s): int(n) for _, c, s, n in (l.split() for l in open(f'{W}/expect.txt'))}
# "scoreboard players list *" prints, per tracked name, "Showing 1 tracked objective(s) for <name>:" then "- bs: <n> (bs)"
ok = {(m[1], m[2]): int(m[3]) for m in re.finditer(r'for ok:(\w+):(\w+):[^\n]*\n- bs: (-?\d+)', log)}
fails = sorted(set(re.findall(r'F:(\w+):(\w+):(-?\d+),(-?\d+),(-?\d+)', log)))
packs = re.findall(r'Pack Stack - \[\d+\] (.*?) \(id', log)
lines = log.splitlines()
# console /testforblock on the palette row: a wrong block, a wrong state or an id the game doesn't know
tfb = [l for l in lines if re.search(r'The block at .* \(expected: (?!Barrier\))|did not match the expected|Syntax error|nknown block', l)]
names = re.findall(r'The block at \S+ is (.*?) \(expected: Barrier\)', log)  # what really sits there
errs = [l for l in lines if re.search(r'\b(ERROR|WARN)\b', l) and not re.search(
    r'No targets matched|[Tt]elemetry|did not match|The block at|Block State|Content logging', l)]

print(f'packs on the world stack: {len(packs)} (want {len([c for c in cases if c != "probe"]) + 1})')
allpass = len(packs) == len([c for c in cases if c != 'probe']) + 1 and len(ok) > 0
for c in cases:
    bad = [f for f in fails if f[0] == c]
    rows = [(s, ok.get((c, s)), n) for (cc, s), n in expect.items() if cc == c]
    good = all(o == n for _, o, n in rows) and not bad
    allpass &= good
    print(f'{c:8s} {"PASS" if good else "FAIL"}  ' + '  '.join(f'{s}:{o}/{n}' for s, o, n in rows)
          + (f'  failures={len(bad)} e.g. {bad[:4]}' if bad else ''))
print(f'checks: {sum(ok.values())} of {sum(expect.values())} blocks found in place')
if 'palette' in cases:
    pal = json.load(open(f'{W}/exports/palette.json'))
    print(f'palette row: {len(names)} of {len(pal["vox"])} blocks named by the game (full list in {W}/palette-names.txt)')
    with open(f'{W}/palette-names.txt', 'w') as f:
        for name, v in zip(names, pal['vox']): f.write(f'{v[3]}\t{v[4]}\t{name}\n')
for title, rows in ((f'palette /testforblock mismatches ({len(tfb)}):', tfb[:40]), ('server errors/warnings:', errs[:20])):
    if rows: allpass = False; print(title)
    for r in rows: print('  ', r[:200])
print('GAME PASS' if allpass else 'GAME FAIL')
sys.exit(0 if allpass else 1)
