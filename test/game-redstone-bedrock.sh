#!/usr/bin/env bash
# Real-game proof for the song -> note-block machine .mcpack on a Bedrock Dedicated Server (Docker image
# itzg/minecraft-bedrock-server), same rig as test/game-bedrock.sh.
# 1. test/make-redstone.mjs writes the machine packs + the expected cells and note timings (from the song).
# 2. test/redstone_cmds.py writes the console commands and a check pack: functions that test every block and state,
#    and a Script API module that, once the start block is powered, records each tick which note blocks report
#    redstone power (Block.getRedstonePower) and which repeaters are powered_repeater.
# 3. test/redstone_check.py compares them with the song. GAME PASS / GAME FAIL.
# Bedrock note pitch lives in block entity NBT that no command or script can read; see the report for the proxy.
# Starting the server accepts Mojang's EULA, so this refuses to run unless ACCEPT_EULA=1.
# PY: a python with amulet-leveldb + nbtlib (pip) to read note pitches from the saved world; without them that check fails.
# usage: ACCEPT_EULA=1 [PY=python3] [PORT=19145] [DATA=test-out/bds-data] [CMDS=<file> PACK=<dir>] test/game-redstone-bedrock.sh [workdir]
#   CMDS (+ optional PACK, a behavior pack dir to add): skip steps 1-3 and only feed this command file (probes).
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-19145}
IMAGE=${IMAGE:-itzg/minecraft-bedrock-server:latest}
DATA=${DATA:-test-out/bds-data}
W=${1:-test-out/game-redstone-bedrock}
C=blockshot-w13-$(openssl rand -hex 3)

[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not running"; exit 2; }

rm -rf "$W"; mkdir -p "$W" "$DATA"
WD="$DATA/worlds/bsr"; rm -rf "$WD"; mkdir -p "$WD/behavior_packs"
packs=()
if [ -n "${CMDS:-}" ]; then cp "$CMDS" "$W/cmds.txt"; [ -n "${PACK:-}" ] && cp -R "$PACK" "$W/checkpack"; else
  node test/make-redstone.mjs "$W/exports" > "$W/summary.json"
  python3 test/redstone_cmds.py bedrock "$W/exports" "$W/checkpack" > "$W/cmds.txt"
  for f in "$W"/exports/*.mcpack; do
    c=$(basename "$f" .mcpack); unzip -q "$f" -d "$WD/behavior_packs/bs_$c"
    packs+=("$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["header"]["uuid"])' "$WD/behavior_packs/bs_$c/manifest.json")")
  done
fi
if [ -d "$W/checkpack" ]; then
  cp -R "$W/checkpack" "$WD/behavior_packs/bscheck"
  packs+=("$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["header"]["uuid"])' "$W/checkpack/manifest.json")")
fi
python3 -c 'import json,sys; print(json.dumps([{"pack_id": u, "version": [1, 0, 0]} for u in sys.argv[1:]]))' "${packs[@]}" > "$WD/world_behavior_packs.json"

VER=EXISTING; ls "$DATA"/bedrock_server-* >/dev/null 2>&1 || VER=LATEST
docker run -d --name "$C" --platform linux/amd64 -e EULA=TRUE -e VERSION=$VER -e SERVER_PORT="$PORT" -e SERVER_PORT_V6=$((PORT + 1)) \
  -e LEVEL_NAME=bsr -e LEVEL_TYPE=FLAT -e ALLOW_CHEATS=true -e GAMEMODE=creative -e ONLINE_MODE=false -e ALLOW_LIST=false \
  -e CONTENT_LOG_CONSOLE_OUTPUT_ENABLED=true -e TICK_DISTANCE=4 -p "$PORT:$PORT/udp" -v "$PWD/$DATA:/data" "$IMAGE" >/dev/null
cleanup() { rc=$?; docker logs "$C" > "$W/log.txt" 2>&1 || true; [ $rc = 0 ] || echo "GAME FAIL (exit $rc)"; docker stop "$C" >/dev/null 2>&1 || true; docker rm "$C" >/dev/null 2>&1 || true; }
trap cleanup EXIT

log() { docker logs "$C" 2>&1; }
wait_for() { # pattern, seconds
  for _ in $(seq "$2"); do log | grep "$1" >/dev/null && return 0
    [ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || { echo "server died"; log | tail -30; return 1; }; sleep 1; done
  echo "timeout waiting for $1"; log | tail -30; return 1
}
# send-command in the image can't find the server under Rosetta emulation, so write to its stdin directly
send() { docker exec -i "$C" sh -c 'for p in /proc/[0-9]*; do case "$(tr "\0" " " < $p/cmdline)" in ./bedrock_server-*) cat > $p/fd/0; exit;; esac; done; echo "no server process" >&2; exit 2'; }

wait_for 'Server started' 900
echo "server: $(log | grep -o 'Version: [0-9.]*' | head -1)"
batch=()
while IFS= read -r line; do
  case "$line" in
    '#WAIT '*) k=${#batch[@]}; [ "$k" = 0 ] || printf '%s\n' "${batch[@]}" | send; batch=()
       sleep $(( ${line#\#WAIT } + k / 15 )) ;;  # the server runs about one console command per tick
    '#'*) ;;
    *) batch+=("$line") ;;
  esac
done < "$W/cmds.txt"
[ ${#batch[@]} = 0 ] || printf '%s\n' "${batch[@]}" | send
wait_for 'BSDONE' 1800
sleep 2
log > "$W/log.txt"
[ -n "${CMDS:-}" ] && exit 0
# stop the server so it saves the world; the checker reads each note block's pitch from its block entity there
printf 'stop\n' | send || true
for _ in $(seq 90); do [ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || break; sleep 1; done
log > "$W/log.txt"
LDB="$WD/db" ${PY:-python3} test/redstone_check.py bedrock "$W"
