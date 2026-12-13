#!/usr/bin/env bash
# Real-game proof for the Java datapack on a vanilla server (no mods).
# Builds the test exports, makes a fresh superflat world with the datapacks, starts the server,
# /reloads, places each build 5 ways (console + marker entities facing n/s/e/w) and checks every block
# with `execute if block`. Prints GAME PASS or GAME FAIL and exits 0/1.
#
# Starting a server accepts Mojang's EULA, so this refuses to run unless ACCEPT_EULA=1 is set by someone
# allowed to accept it.
# usage: ACCEPT_EULA=1 [JAVA=java] [JAR=server.jar] [PORT=25590] [PY=python3] test/game-java.sh [workdir]
set -euo pipefail
cd "$(dirname "$0")/.."
JAVA=${JAVA:-java}
JAR=${JAR:-$HOME/.claude/orchestrator-state/blockshot/rig/server.jar}
PORT=${PORT:-25590}
PY=${PY:-python3}
W=${1:-test-out/game-java}
CASES=${CASES:-wide air small states halves shaped museum}

[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
"$JAVA" -version >/dev/null 2>&1 || { echo "no java at $JAVA"; exit 2; }
[ -f "$JAR" ] || { echo "no server jar at $JAR"; exit 2; }

rm -rf "$W"; mkdir -p "$W/world/datapacks"
TARGET=${TARGET:-} node test/make-game.mjs "$W/exports" >/dev/null
for c in $CASES; do cp "$W/exports/$c.datapack.zip" "$W/world/datapacks/bs_$c.zip"; done
"$PY" test/game_cmds.py "$W/exports" $CASES > "$W/cmds.txt" 2> "$W/expect.txt"
EXPECT=$(awk '/^EXPECT/{print $2}' "$W/expect.txt")

cp "$JAR" "$W/server.jar"
echo "eula=true" > "$W/eula.txt"
cat > "$W/server.properties" <<EOF
level-name=world
level-type=minecraft\:flat
generate-structures=false
online-mode=false
server-port=$PORT
spawn-protection=0
view-distance=3
simulation-distance=3
max-players=1
sync-chunk-writes=false
EOF

mkfifo "$W/in"
( cd "$W" && exec "$JAVA" -Xmx2G -jar server.jar nogui < in > log.txt 2>&1 ) &
PID=$!
exec 3> "$W/in"
cleanup() { rc=$?; [ $rc = 0 ] || echo "GAME FAIL (exit $rc)"; echo stop >&3 2>/dev/null || true; for _ in $(seq 60); do kill -0 $PID 2>/dev/null || break; sleep 1; done; kill $PID 2>/dev/null || true; exec 3>&- || true; }
trap cleanup EXIT

wait_for() { # pattern, seconds
  for _ in $(seq "$2"); do grep -q "$1" "$W/log.txt" 2>/dev/null && return 0; kill -0 $PID 2>/dev/null || { echo "server died"; tail -30 "$W/log.txt"; return 1; }; sleep 1; done
  echo "timeout waiting for $1"; tail -30 "$W/log.txt"; return 1
}
wait_for 'Done (' 600

# the user's flow: packs sit in the world's datapacks folder, then /reload
echo "reload" >&3
for c in $CASES; do echo "datapack enable \"file/bs_$c.zip\"" >&3; done
echo "datapack list enabled" >&3
sleep 5

# feed commands, pausing at each #WAIT so forceloaded chunks are ready before /place
while IFS= read -r line; do
  if [ "$line" = "#WAIT" ]; then sleep 10; else printf '%s\n' "$line" >&3; fi
done < "$W/cmds.txt"
wait_for 'BSDONE' 900

OK=$(grep -o 'ok has [0-9]* \[bs\]' "$W/log.txt" | tail -1 | awk '{print $3}' || true)
BAD=$(grep -c 'BSFAIL' "$W/log.txt" || true)
PACKERR=$(grep -iE "failed to (load|parse)|couldn't load|unknown function|incompatible|error.*(blockshot|bs_)" "$W/log.txt" | grep -v BSFAIL || true)
echo "packs: $(grep -o 'There are [0-9]* data pack.*' "$W/log.txt" | tail -1)"
echo "checks: ok=$OK expected=$EXPECT failures=$BAD"
[ -n "$PACKERR" ] && { echo "pack errors:"; echo "$PACKERR" | head -20; }
grep 'BSFAIL' "$W/log.txt" | head -10 || true
# w11-museum: every sign's text, read back with /data get block (quotes may print escaped, so drop backslashes)
SIGNS=ok; grep -q '^SIGN' "$W/expect.txt" && SIGNS=$("$PY" - "$W" <<'PYEOF'
import json, re, sys
W = sys.argv[1]; log = open(f'{W}/log.txt', encoding='utf-8').read().replace('\\', '')
want = [l.split(' ', 4) for l in open(f'{W}/expect.txt', encoding='utf-8') if l.startswith('SIGN')]
ver = re.search(r'server version (\S+)', log)[1]
# up to 1.21.4 sign lines are JSON text; newer games must have upgraded them to plain text (no {"text": left)
legacy = ver.startswith('1.20') or ver in ('1.21', '1.21.1', '1.21.2', '1.21.3', '1.21.4')
bad = []
for _, x, y, z, lines in want:
    row = next((r for r in log.splitlines() if f'{x}, {y}, {z} has the following block data' in r), '')
    # the 4 messages exactly (test titles have no ", "): strip each element's quotes and, up to 1.21.4, its {"text":...}
    m = re.search(r'messages: \[(.*)\]', row); got = []
    for it in (m[1].split(', ') if m else []):
        it = it[1:-1]
        if legacy and it.startswith('{"text":"') and it.endswith('"}'): it = it[9:-2]
        elif legacy and len(it) >= 2 and it[0] == it[-1] == '"': it = it[1:-1]  # w5b-infra: 1.21.1 keeps a plain JSON string, same text
        got.append(it)
    w = json.loads(lines); w += [''] * (4 - len(w))
    if got != w: bad.append((x, y, z, w, got, row[-160:]))
print(f'signs read back: {len(want) - len(bad)} of {len(want)}', file=sys.stderr)
for b in bad[:5]: print('  SIGNFAIL', b, file=sys.stderr)
print('ok' if not bad else 'bad')
PYEOF
)
# w11-museum: the museum's own report: every placement finished (placed = runs) and none failed
MUS=ok
while read -r _ slug n; do
  echo "museum $slug: $(grep -o "${slug}_placed has [0-9]*\|${slug}_failed has [0-9]*" "$W/log.txt" | tr '\n' ' ')(want placed $n, failed 0)"
  grep -q "${slug}_placed has $n \[bs_museum\]" "$W/log.txt" && grep -q "${slug}_failed has 0 \[bs_museum\]" "$W/log.txt" || MUS=bad
done < <(grep '^MUSEUM' "$W/expect.txt" || true)
if [ "${OK:-0}" = "$EXPECT" ] && [ "$BAD" = 0 ] && [ -z "$PACKERR" ] && [ "$SIGNS" = ok ] && [ "$MUS" = ok ]; then echo "GAME PASS"; else exit 1; fi
