#!/usr/bin/env bash
# Real-game check of map colors on Bedrock: does a Bedrock map draw each palette block in the same color as Java
# (mapart.js / mapcolors.js, read from the Java game's code)? On a Bedrock Dedicated Server (Docker, like
# test/game-bedrock.sh) it places one of every palette block in a fresh superflat world, and a test behavior pack's
# script asks the game for each block's map color (@minecraft/server BlockMapColorComponent: the color a map uses
# for that block, plus its biome-tinted color). test/check_bedrock_map.py compares them with Java's base map colors.
# Prints MAP COLORS SAME or MAP COLORS DIFFER (with the list), and exits 0/1.
# Why not a real held map: BDS 1.26.70 takes players only over NetherNet (WebRTC; inside the container only
# [::]:7551 is open), and the offline test client (npm bedrock-protocol 3.62) gets connecterror:14 from it, so no
# map can be filled headless here (measured 2026-12-13). Map shading is therefore not checked by this test.
# Starting the server accepts Mojang's EULA: needs ACCEPT_EULA=1. BS_MUTATE=1 swaps 3 pairs of expected colors
# (must show up as differences).
# usage: ACCEPT_EULA=1 [PORT=19147] [DATA=test-out/bds-data] [MCSERVER=2.4.0] test/game-bedrock-map.sh [workdir]
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-19147}
IMAGE=${IMAGE:-itzg/minecraft-bedrock-server:latest}
DATA=${DATA:-test-out/bds-data}
MCSERVER=${MCSERVER:-2.4.0}
W=${1:-test-out/game-bedrock-map}
C=blockshot-bdsmap-$(openssl rand -hex 3)
[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not running"; exit 2; }

rm -rf "$W"; mkdir -p "$W" "$DATA"
node test/make-bedrock-map.mjs "$W/gen"
WD="$DATA/worlds/bs"; rm -rf "$WD"; P="$WD/behavior_packs/bsmap"; mkdir -p "$P/functions/bscheck" "$P/scripts"
cp "$W/gen/calib.mcfunction" "$P/functions/bscheck/calib.mcfunction"
cat > "$P/manifest.json" <<JSON
{"format_version": 2, "header": {"name": "Blockshot map color test", "description": "test only", "uuid": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0101", "version": [1, 0, 0], "min_engine_version": [1, 21, 0]},
 "modules": [{"type": "data", "uuid": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0102", "version": [1, 0, 0]},
             {"type": "script", "language": "javascript", "uuid": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0103", "version": [1, 0, 0], "entry": "scripts/main.js"}],
 "dependencies": [{"module_name": "@minecraft/server", "version": "$MCSERVER"}]}
JSON
# one line per block: BSMAPCOLOR x y z <block id> <color rgba 0..1> <tinted color> <tint method>
cat > "$P/scripts/main.js" <<'JS'
import { system, world } from '@minecraft/server';
const c = v => v ? [v.red, v.green, v.blue, v.alpha].map(x => x.toFixed(6)).join(',') : 'none';
system.afterEvents.scriptEventReceive.subscribe(e => {
  if (e.id !== 'bs:mapcolors') return;
  const [n, y, z] = e.message.split(' ').map(Number), d = world.getDimension('overworld');
  for (let x = 0; x < n; x++) {
    const b = d.getBlock({ x, y, z }), m = b?.getComponent('minecraft:map_color');
    console.warn(`BSMAPCOLOR ${x} ${y} ${z} ${b?.typeId} ${c(m?.color)} ${c(m?.tintedColor)} ${m?.tintMethod}`);
  }
  console.warn('BSMAPDONE');
});
JS
echo '[{"pack_id": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0101", "version": [1, 0, 0]}]' > "$WD/world_behavior_packs.json"

VER=EXISTING; ls "$DATA"/bedrock_server-* >/dev/null 2>&1 || VER=LATEST
docker run -d --name "$C" --platform linux/amd64 -e EULA=TRUE -e VERSION=$VER -e SERVER_PORT="$PORT" -e SERVER_PORT_V6=$((PORT + 1)) \
  -e LEVEL_NAME=bs -e LEVEL_TYPE=FLAT -e ALLOW_CHEATS=true -e GAMEMODE=creative -e ONLINE_MODE=false -e ALLOW_LIST=false \
  -e CONTENT_LOG_CONSOLE_OUTPUT_ENABLED=true -e TICK_DISTANCE=4 -p "$PORT:$PORT/udp" -v "$PWD/$DATA:/data" "$IMAGE" >/dev/null
cleanup() { rc=$?; set +e; docker logs "$C" > "$W/log.txt" 2>&1; [ $rc = 0 ] || echo "MAP COLORS DIFFER (exit $rc)"
  docker stop "$C" >/dev/null 2>&1; docker rm "$C" >/dev/null 2>&1; }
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
N=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$W/gen/expect.json")
printf 'gamerule randomtickspeed 0\ntickingarea add 0 -60 0 %s -60 0 bsmap\n' "$((N - 1))" | send
sleep 15
printf 'function bscheck/calib\n' | send
sleep 10
printf 'scriptevent bs:mapcolors %s -60 0\n' "$N" | send
wait_for 'BSMAPDONE' 120
log > "$W/log.txt"
python3 test/check_bedrock_map.py "$W"
