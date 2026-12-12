# Reads the BDS log of test/game-bedrock.sh and prints a verdict per case, then GAME PASS / GAME FAIL.
# usage: python game_bedrock_check.py <workdir> <case>...
import re, sys
W, cases = sys.argv[1], sys.argv[2:]
log = open(f'{W}/log.txt').read()
expect = {(c, s): int(n) for _, c, s, n in (l.split() for l in open(f'{W}/expect.txt'))}
ok = {}
for m in re.finditer(r'ok:(\w+):(\w+)\W+?(?:bs: )?(-?\d+)', log): ok[(m[1], m[2])] = int(m[3])
fails = re.findall(r'F:(\w+):(\w+):(-?\d+),(-?\d+),(-?\d+)', log)
packs = re.findall(r'Pack Stack - \[\d+\] (.*?) \(id', log)
errs = [l for l in log.splitlines() if re.search(r'ERROR|WARN', l) and not re.search(
    r'No targets matched|telemetry|Telemetry|did not match|The block at|Block State', l)]
tfb = re.findall(r'The block at (\S+) is (.*?) \(expected: (.*?)\)', log) + re.findall(r'Syntax error.*|Unknown block.*|is invalid on Block.*', log)
print(f'packs on the world stack: {len(packs)}')
allpass = len(packs) == len(cases) + 1
for c in cases:
    bad = [f for f in fails if f[0] == c]
    rows = [(s, ok.get((c, s)), n) for (cc, s), n in expect.items() if cc == c]
    good = all(o == n for _, o, n in rows) and not bad
    allpass &= good
    print(f'{c:8s} {"PASS" if good else "FAIL"}  ' + '  '.join(f'{s}:{o}/{n}' for s, o, n in rows) + (f'  failures={len(set(bad))} e.g. {sorted(set(bad))[:5]}' if bad else ''))
print(f'checks: {sum(v for v in ok.values())} of {sum(expect.values())} blocks found')
if tfb: allpass = False; print('palette /testforblock mismatches:'); [print('  ', t) for t in tfb[:40]]
if errs: print('server errors/warnings:'); [print('  ', e[:200]) for e in errs[:20]]
print('GAME PASS' if allpass and not errs else 'GAME FAIL')
sys.exit(0 if allpass and not errs else 1)
