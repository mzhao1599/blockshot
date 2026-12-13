#!/usr/bin/env bash
# Real-game proof for the song -> note-block machine on a vanilla Java server (no mods).
# 1. test/make-redstone.mjs writes the machine datapacks + the expected cells and note timings (from the song).
# 2. test/redstone_cmds.py writes the console commands and a test datapack whose tick function records, for every
#    note block, the first game tick it is powered (the tick it plays).
# 3. The server places each machine 5 ways (console + markers facing n/s/e/w), checks every block and state,
#    presses the start button of the console copy (setblock redstone_block on the start block), then dumps scores.
# 4. test/redstone_check.py compares states and the played note sequence with the song. GAME PASS / GAME FAIL.
# Starting a server accepts Mojang's EULA, so this refuses to run unless ACCEPT_EULA=1.
# usage: ACCEPT_EULA=1 [JAVA=java] [JAR=server.jar] [PORT=25595] [PY=python3] [CMDS=<file>] test/game-redstone-java.sh [workdir]
#   CMDS: skip steps 1, 2 and 4 and only feed this command file (probes).
set -euo pipefail
cd "$(dirname "$0")/.."
JAVA=${JAVA:-java}
JAR=${JAR:-$HOME/.claude/orchestrator-state/blockshot/rig/server.jar}
PORT=${PORT:-25595}
PY=${PY:-python3}
W=${1:-test-out/game-redstone-java}

[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
"$JAVA" -version >/dev/null 2>&1 || { echo "no java at $JAVA"; exit 2; }
[ -f "$JAR" ] || { echo "no server jar at $JAR"; exit 2; }

rm -rf "$W"; mkdir -p "$W/world/datapacks"
if [ -n "${CMDS:-}" ]; then cp "$CMDS" "$W/cmds.txt"; else
  node test/make-redstone.mjs "$W/exports" > "$W/summary.json"
  "$PY" test/redstone_cmds.py java "$W/exports" "$W/world/datapacks/bscheck" > "$W/cmds.txt"
  for f in "$W"/exports/*.datapack.zip; do cp "$f" "$W/world/datapacks/bs_$(basename "$f" .datapack.zip).zip"; done
fi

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
pause-when-empty-seconds=0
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
echo "server: $(grep -o 'server version [^ ]*' "$W/log.txt" | head -1)"
echo "reload" >&3
for p in "$W"/world/datapacks/*; do echo "datapack enable \"file/$(basename "$p")\"" >&3; done
echo "datapack list enabled" >&3
sleep 5

# feed commands; "#WAIT n" pauses n seconds (chunks loading, the song playing)
while IFS= read -r line; do
  case "$line" in '#WAIT '*) sleep "${line#\#WAIT }" ;; '#'*) ;; *) printf '%s\n' "$line" >&3 ;; esac
  grep -q "pausing" "$W/log.txt" && { echo "server paused itself (no players): ticks stopped"; exit 1; }
done < "$W/cmds.txt"
wait_for 'BSDONE' 900
sleep 2
[ -n "${CMDS:-}" ] && exit 0
"$PY" test/redstone_check.py java "$W"
