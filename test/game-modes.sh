#!/usr/bin/env bash
# Real-game proof for the build modes on a vanilla Java server (no mods):
# 1. mural + ground: the normal datapack, placed 5 ways, every block checked (game_cmds.py).
# 2. map art: the aligned datapack run from spots on tile edges and negative coordinates; every block
#    checked where the map grid says it belongs (mapart_cmds.py).
# 3. the maps themselves: a tiny protocol bot (mapbot.py) holds an empty map in each tile, the game draws
#    it, and every map's 16384 color bytes must equal mapart.js's prediction (check_mapdat.py); a copy
#    shifted one block must not.
# Prints GAME PASS or GAME FAIL. Starting a server accepts Mojang's EULA: needs ACCEPT_EULA=1.
# SKIP_MAPS=1 skips step 3 (older game jars: the bot speaks only the jar's own protocol from 1.20.5 on).
# usage: ACCEPT_EULA=1 [JAVA=java] [JAR=server.jar] [PORT=25593] [PY=python3] [PHOTO=img] [SKIP_MAPS=1] test/game-modes.sh [workdir]
set -euo pipefail
cd "$(dirname "$0")/.."
JAVA=${JAVA:-java}
JAR=${JAR:-$HOME/.claude/orchestrator-state/blockshot/rig/server.jar}
PORT=${PORT:-25593}
PY=${PY:-python3}
PHOTO=${PHOTO:-$HOME/.claude/orchestrator-state/blockshot/rig/photos/dog.jpg}
W=${1:-test-out/game-modes}
[ "${ACCEPT_EULA:-}" = 1 ] || { echo "refusing: set ACCEPT_EULA=1 only once the EULA has been accepted by its owner"; exit 2; }
"$JAVA" -version >/dev/null 2>&1 || { echo "no java at $JAVA"; exit 2; }
[ -f "$JAR" ] || { echo "no server jar at $JAR"; exit 2; }

rm -rf "$W"; mkdir -p "$W/world/datapacks" "$W/exports"
SIZE=$("$PY" -c "from PIL import Image; im=Image.open('$PHOTO').convert('RGBA'); im.thumbnail((512,512)); open('$W/photo.rgba','wb').write(im.tobytes()); print(f'{im.width}:{im.height}')")
node test/make-modes.mjs "$W/exports" "$W/photo.rgba:$SIZE"
"$PY" test/check_game.py "$W/exports" mural ground
"$PY" test/check_mapart.py "$W/exports" tools/mapcolors/mapcolors.json
for c in mural ground; do cp "$W/exports/$c.datapack.zip" "$W/world/datapacks/bs_$c.zip"; done
for c in mapflat mapstair map2x2; do cp "$W/exports/$c.mapart.zip" "$W/world/datapacks/bs_$c.zip"; done
"$PY" test/game_cmds.py "$W/exports" mural ground > "$W/cmds.txt" 2> "$W/expect.txt"
"$PY" test/mapart_cmds.py "$W/exports" > "$W/mapcmds.txt" 2> "$W/mapexpect.txt"
EXPECT=$(awk '{print $2}' "$W/expect.txt"); MEXPECT=$(awk '{print $2}' "$W/mapexpect.txt")

cp "$JAR" "$W/server.jar"
# the bot needs this exact game's packet ids and protocol number
SKIP_MAPS=${SKIP_MAPS:-}
[ -n "$SKIP_MAPS" ] || ( cd "$W" && "$JAVA" -DbundlerMainClass=net.minecraft.data.Main -jar server.jar --reports --output gen > gen.log 2>&1 )
PROTO=$(unzip -p "$JAR" version.json | "$PY" -c "import json,sys; print(json.load(sys.stdin)['protocol_version'])") || PROTO=0
echo "eula=true" > "$W/eula.txt"
cat > "$W/server.properties" <<PROPS
level-name=world
level-type=minecraft\:flat
generate-structures=false
online-mode=false
server-port=$PORT
spawn-protection=0
difficulty=peaceful
view-distance=4
simulation-distance=4
max-players=2
allow-flight=true
network-compression-threshold=-1
sync-chunk-writes=false
white-list=false
enforce-whitelist=false
pause-when-empty-seconds=-1
PROPS

mkfifo "$W/in"
( cd "$W" && exec "$JAVA" -Xmx2G -jar server.jar nogui < in > log.txt 2>&1 ) &
PID=$!
BOT=
exec 3> "$W/in"
cleanup() { rc=$?; [ $rc = 0 ] || echo "GAME FAIL (exit $rc)"; [ -n "$BOT" ] && kill $BOT 2>/dev/null; echo stop >&3 2>/dev/null || true; for _ in $(seq 60); do kill -0 $PID 2>/dev/null || break; sleep 1; done; kill $PID 2>/dev/null || true; exec 3>&- || true; }
trap cleanup EXIT
wait_for() { # pattern, seconds
  for _ in $(seq "$2"); do grep -q "$1" "$W/log.txt" 2>/dev/null && return 0; kill -0 $PID 2>/dev/null || { echo "server died"; tail -30 "$W/log.txt"; return 1; }; sleep 1; done
  echo "timeout waiting for $1"; tail -30 "$W/log.txt"; return 1
}
feed() { # command file: #WAIT pauses for chunk loads, #BOT x y z moves the bot and hands it an empty map
  while IFS= read -r line; do
    case "$line" in
      "#WAIT") sleep 10 ;;
      "#BOT "*) [ -n "$SKIP_MAPS" ] && continue; set -- $line; printf 'tp bsbot %s %s %s\nitem replace entity bsbot weapon.mainhand with minecraft:map\n' "$2" "$3" "$4" >&3; sleep 8 ;;
      *) printf '%s\n' "$line" >&3 ;;
    esac
  done < "$1"
}
wait_for 'Done (' 600
echo "reload" >&3
for c in mural ground mapflat mapstair map2x2; do echo "datapack enable \"file/bs_$c.zip\"" >&3; done
echo "datapack list enabled" >&3
sleep 5

feed "$W/cmds.txt"; wait_for 'BSDONE' 900
OK=$(grep -o 'ok has [0-9]* \[bs\]' "$W/log.txt" | tail -1 | awk '{print $3}' || true)

if [ -z "$SKIP_MAPS" ]; then
  "$PY" test/mapbot.py "$PORT" "$W/gen/reports/packets.json" "$PROTO" bsbot > "$W/bot.log" 2>&1 &
  BOT=$!
  wait_for 'bsbot joined the game' 60
  echo "gamemode survival bsbot" >&3
fi  # creative keeps the empty map in hand and drops the drawn one elsewhere
feed "$W/mapcmds.txt"; wait_for 'BSMAPSAVED' 900; sleep 5
MOK=$(grep -o 'ok has [0-9]* \[bsm\]' "$W/log.txt" | tail -1 | awk '{print $3}' || true)
BAD=$(grep -cE 'BSFAIL|map area did not load' "$W/log.txt" || true)
PACKERR=$(grep -iE "failed to (load|parse)|couldn't load|unknown function|incompatible|error.*(blockshot|bs_)" "$W/log.txt" | grep -v BSFAIL || true)
echo "packs: $(grep -o 'There are [0-9]* data pack.*' "$W/log.txt" | tail -1)"
echo "mural+ground checks: ok=$OK expected=$EXPECT"
echo "map-art block checks: ok=$MOK expected=$MEXPECT failures=$BAD"
[ -n "$PACKERR" ] && { echo "pack errors:"; echo "$PACKERR" | head -20; }
grep -E 'BSFAIL|did not load' "$W/log.txt" | head -10 || true
grep -E 'map art placed|forceloaded|No chunks' "$W/log.txt" | sed 's/.*INFO\]: //' | head -12 || true
MAPRC=0; [ -n "$SKIP_MAPS" ] && echo "maps: skipped (SKIP_MAPS)" || "$PY" test/check_mapdat.py "$W/world" "$W/exports" || MAPRC=1
if [ "${OK:-0}" = "$EXPECT" ] && [ "${MOK:-0}" = "$MEXPECT" ] && [ "$BAD" = 0 ] && [ -z "$PACKERR" ] && [ $MAPRC = 0 ]; then echo "GAME PASS"; else exit 1; fi
