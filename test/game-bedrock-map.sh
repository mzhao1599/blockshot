#!/usr/bin/env bash
# Real-game check of map art on Bedrock: does a Bedrock map show what mapart.js predicts (Java's map colors and
# shading)? On a Bedrock Dedicated Server (Docker, like test/game-bedrock.sh) it builds, in a fresh superflat world:
# a calibration square (every palette block at all 3 shades) and mapart.js's flat 1x1, staircase 1x1 and
# staircase 2x2 map art, each on Java's map grid (test/make-bedrock-map.mjs). A tiny offline Bedrock client
# (test/bedrock_mapbot.mjs, npm bedrock-protocol) then holds a fresh map in each square; the server fills it and
# sends its pixels, and test/check_bedrock_map.py compares every pixel with the prediction and reports, per
# palette block and shade, the color Bedrock really draws.
# Prints MAP MATCH (every pixel as predicted) or MAP DIFFER, and exits 0/1.
# Starting the server accepts Mojang's EULA: needs ACCEPT_EULA=1. BS_MUTATE=1: the staircase map is loaded 1 block
# off the grid (must show up as differing pixels).
# The bot connects to UDP PORT+2 (a relay in the container, test/udp_relay.pl), so PORT..PORT+2 must be free.
# usage: ACCEPT_EULA=1 BOT_MODULES=<dir with node_modules/bedrock-protocol> [PORT=19147] [DATA=test-out/bds-data] test/game-bedrock-map.sh [workdir]
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-19147}
IMAGE=${IMAGE:-itzg/minecraft-bedrock-server:latest}
DATA=${DATA:-test-out/bds-data}
PHOTO=${PHOTO:-$HOME/.claude/orchestrator-state/blockshot/rig/photos/dog.jpg}
W=${1:-test-out/game-bedrock-map}
C=blockshot-bdsmap-$(openssl rand -hex 3)
[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
[ -d "${BOT_MODULES:-}/node_modules/bedrock-protocol" ] || { echo "set BOT_MODULES to a folder with node_modules/bedrock-protocol (npm i bedrock-protocol)"; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not running"; exit 2; }

rm -rf "$W"; mkdir -p "$W" "$DATA"
ffmpeg -loglevel error -y -i "$PHOTO" -vf scale=256:192 -f rawvideo -pix_fmt rgba "$W/photo.raw"
node test/make-bedrock-map.mjs "$W/gen" "$W/photo.raw:256:192" | tee "$W/summary.json"

WD="$DATA/worlds/bs"; rm -rf "$WD"; P="$WD/behavior_packs/bsmap"; mkdir -p "$P/functions/bscheck" "$P/structures"
cp -R "$W/gen/structures" "$P/structures/bscheck"; cp "$W/gen/calib.mcfunction" "$P/functions/bscheck/calib.mcfunction"
cat > "$P/manifest.json" <<'JSON'
{"format_version": 2, "header": {"name": "Blockshot map test", "description": "test only", "uuid": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0101", "version": [1, 0, 0], "min_engine_version": [1, 21, 0]},
 "modules": [{"type": "data", "uuid": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0102", "version": [1, 0, 0]}]}
JSON
echo '[{"pack_id": "6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0101", "version": [1, 0, 0]}]' > "$WD/world_behavior_packs.json"

VER=EXISTING; ls "$DATA"/bedrock_server-* >/dev/null 2>&1 || VER=LATEST
docker run -d --name "$C" --platform linux/amd64 -e EULA=TRUE -e VERSION=$VER -e SERVER_PORT="$PORT" -e SERVER_PORT_V6=$((PORT + 1)) \
  -e LEVEL_NAME=bs -e LEVEL_TYPE=FLAT -e ALLOW_CHEATS=true -e GAMEMODE=creative -e ONLINE_MODE=false -e ALLOW_LIST=false \
  -e DIFFICULTY=peaceful -e CONTENT_LOG_CONSOLE_OUTPUT_ENABLED=true -e TICK_DISTANCE=4 -e VIEW_DISTANCE=12 \
  -p "$((PORT + 2)):$((PORT + 2))/udp" -v "$PWD/$DATA:/data" "$IMAGE" >/dev/null
BOT=
cleanup() { rc=$?; set +e; [ -n "$BOT" ] && kill "$BOT" 2>/dev/null; docker logs "$C" > "$W/log.txt" 2>&1 || true; [ $rc = 0 ] || echo "MAP DIFFER (exit $rc)"
  docker stop "$C" >/dev/null 2>&1 || true; docker rm "$C" >/dev/null 2>&1 || true; }
trap cleanup EXIT
log() { docker logs "$C" 2>&1; }
wait_for() { # file-or-"server", pattern, seconds
  for _ in $(seq "$3"); do { [ "$1" = server ] && log || cat "$1"; } 2>/dev/null | grep "$2" >/dev/null && return 0
    [ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || { echo "server died"; log | tail -30; return 1; }; sleep 1; done
  echo "timeout waiting for $2"; log | tail -30; return 1
}
# send-command in the image can't find the server under Rosetta emulation, so write to its stdin directly
send() { docker exec -i "$C" sh -c 'for p in /proc/[0-9]*; do case "$(tr "\0" " " < $p/cmdline)" in ./bedrock_server-*) cat > $p/fd/0; exit;; esac; done; echo "no server process" >&2; exit 2'; }

wait_for server 'Server started' 900
echo "server: $(log | grep -o 'Version: [0-9.]*' | head -1)"
# the bot reaches the server through a relay in the container (see test/udp_relay.pl)
cp test/udp_relay.pl "$DATA/udp_relay.pl"; docker exec -d "$C" perl /data/udp_relay.pl $((PORT + 2)) "$PORT"
{ echo 'gamerule randomtickspeed 0'; echo 'gamerule domobspawning false'; echo 'gamerule maxcommandchainlength 1000000'
  python3 -c 'import json,sys
for k, s in enumerate(json.load(open(sys.argv[1]))["squares"]):
  print("tickingarea add %d -60 %d %d -60 %d bsm%d" % (s["x0"], s["z0"] - 2, s["x0"] + 127, s["z0"] + 127, k))' "$W/gen/expect.json"; } | send
sleep 25
{ echo 'function bscheck/calib'; cat "$W/gen/place.txt"; } | send
sleep 30

NODE_PATH="$BOT_MODULES/node_modules" node test/bedrock_mapbot.mjs $((PORT + 2)) bsbot "$W/maps" > "$W/bot.log" 2>&1 &
BOT=$!
wait_for "$W/bot.log" 'BOT spawned' 120
sleep 5
# a fresh map in the bot's hand in the middle of each square; the server draws it while it is held
python3 -c 'import json,sys
for s in json.load(open(sys.argv[1]))["squares"]: print(s["x0"] + 64, s["z0"] + 64, s["name"])' "$W/gen/expect.json" | while read -r x z name; do
  printf 'tp bsbot %s -10 %s\nreplaceitem entity bsbot slot.weapon.mainhand 0 filled_map\n' "$x" "$z" | send
  echo "square $name at $x $z"; sleep 30
done
log > "$W/log.txt"
python3 test/check_bedrock_map.py "$W"
