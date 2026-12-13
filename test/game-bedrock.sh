#!/usr/bin/env bash
# Real-game proof for the Bedrock .mcpack exports on a Bedrock Dedicated Server (Docker image
# itzg/minecraft-bedrock-server). Builds the test exports, installs each pack into a fresh superflat world
# (world behavior_packs/ + world_behavior_packs.json, cheats on, no experiments), starts the server, loads each
# build 5 ways (console + armor stands facing n/s/e/w through the pack's own function) and checks every block.
# Prints a verdict per case, then GAME PASS or GAME FAIL, and exits 0/1.
#
# Starting the server accepts Mojang's EULA, so this refuses to run unless ACCEPT_EULA=1 is set by someone
# allowed to accept it. The server binary is cached in $DATA (first run downloads it); the world is new each run.
# BS_MUTATE=1 runs the negative control (bad ids + one shifted build); it must print GAME FAIL naming them.
# w15: the build modes' mural and ground (test/make-modes.mjs, same photo) are cases too; their BS_MUTATE plants a
# ground .mcpack with its edge columns swapped and shifts the first case's east-facing build.
# usage: ACCEPT_EULA=1 [BS_MUTATE=1] [PORT=19140] [DATA=test-out/bds-data] [PHOTO=<jpg>] [CASES="..."] test/game-bedrock.sh [workdir]
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-19140}
IMAGE=${IMAGE:-itzg/minecraft-bedrock-server:latest}
DATA=${DATA:-test-out/bds-data}
PHOTO=${PHOTO:-$HOME/.claude/orchestrator-state/blockshot/rig/photos/dog.jpg}
W=${1:-test-out/game-bedrock}
CASES=${CASES:-small wide deep tall air states palette halves shaped museum mural ground}
C=blockshot-bds-$(openssl rand -hex 3)

[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not running"; exit 2; }

rm -rf "$W"; mkdir -p "$W" "$DATA"
if [ -f "$PHOTO" ] && command -v ffmpeg >/dev/null; then  # a real photo build, 'all' palette
  ffmpeg -loglevel error -y -i "$PHOTO" -vf scale=96:72 -f rawvideo -pix_fmt rgba "$W/photo.raw"
  export BS_PHOTO="$W/photo.raw:96:72"; CASES="$CASES photo"
fi
node test/make-game.mjs "$W/exports" > "$W/summary.json"
case " $CASES " in *" mural "*|*" ground "*) node test/make-modes.mjs "$W/exports" ${BS_PHOTO:+"$BS_PHOTO"} > "$W/modes.json";; esac  # w15
python3 test/game_bedrock_cmds.py "$W/exports" "$W/checkpack" $CASES > "$W/cmds.txt" 2> "$W/expect.txt"

# fresh world with every pack on its stack (what "activate the pack" does in the game's world settings)
WD="$DATA/worlds/bs"; rm -rf "$WD"; mkdir -p "$WD/behavior_packs"
packs=()
for c in $CASES; do
  unzip -q "$W/exports/$c.mcpack" -d "$WD/behavior_packs/bs_$c"
  packs+=("$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["header"]["uuid"])' "$WD/behavior_packs/bs_$c/manifest.json")")
done
if [ -n "${BS_MUTATE:-}" ]; then  # negative control, with make-game's bad palette ids: move the first case's east-facing build 1 block
  set -- $CASES
  python3 -c 'import re,sys,glob; f=glob.glob(sys.argv[1]+"/functions/blockshot/*/e.mcfunction")[0]; s=open(f).read(); open(f,"w").write(re.sub(r"~(-?\d+)", lambda m: "~%d" % (int(m[1]) + 1), s, count=1))' "$WD/behavior_packs/bs_$1"
fi
cp -R "$W/checkpack" "$WD/behavior_packs/bscheck"; packs+=(6b1f2a52-9d8e-4b4f-8f0e-3c1d6a7b0001)
python3 -c 'import json,sys; print(json.dumps([{"pack_id": u, "version": [1, 0, 0]} for u in sys.argv[1:]]))' "${packs[@]}" > "$WD/world_behavior_packs.json"

VER=EXISTING; ls "$DATA"/bedrock_server-* >/dev/null 2>&1 || VER=LATEST
docker run -d --name "$C" --platform linux/amd64 -e EULA=TRUE -e VERSION=$VER -e SERVER_PORT="$PORT" -e SERVER_PORT_V6=$((PORT + 1)) \
  -e LEVEL_NAME=bs -e LEVEL_TYPE=FLAT -e ALLOW_CHEATS=true -e GAMEMODE=creative -e ONLINE_MODE=false -e ALLOW_LIST=false \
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

# feed commands in batches, pausing at each #WAIT n (chunks loading, structures placing). w15: each batch ends with
# a marker and the pause starts only once the server has echoed it: a server still busy after start-up once ran the
# ticking-area batch and the next batch in the same tick, so the first case's chunks weren't loaded yet.
batch=(); nb=0
while IFS= read -r line; do
  case "$line" in
    '#WAIT '*) nb=$((nb + 1)); printf '%s\n' ${batch[@]+"${batch[@]}"} "scoreboard players set BSB$nb bs 1" | send; batch=()
       wait_for "for BSB$nb to 1" 600; sleep "${line#\#WAIT }" ;;
    '#'*) ;;
    *) batch+=("$line") ;;
  esac
done < "$W/cmds.txt"
[ ${#batch[@]} = 0 ] || printf '%s\n' "${batch[@]}" | send
wait_for 'for BSDONE to 1' 1800
log > "$W/log.txt"

python3 test/game_bedrock_check.py "$W" $CASES probe
