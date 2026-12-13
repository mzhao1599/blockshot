#!/usr/bin/env bash
# Map color of every palette block, read from the game's own code (no textures, numbers only).
# Needs a JDK and the Minecraft Java server jar (bundler). Writes tools/mapcolors/mapcolors.json;
# tools/mapcolors/gen.mjs then writes the table into mapcolors.js.
# usage: tools/mapcolors/build.sh <server.jar> [javac/java dir]
set -euo pipefail
cd "$(dirname "$0")/../.."
JAR=$1; BIN=${2:-}; [ -n "$BIN" ] && BIN="$BIN/"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
( cd "$T" && unzip -q "$JAR" 'META-INF/versions/*' 'META-INF/libraries/*' )
CP=$(find "$T/META-INF" -name '*.jar' | tr '\n' ':')
node -e "import('./palette.js').then(({BLOCKS})=>console.log(BLOCKS.map(b=>b.id+' '+Object.entries(b.states?.java||{}).map(([k,v])=>k+'='+v).join(',')).join('\n')))" > "$T/ids.txt"
"${BIN}javac" -nowarn -cp "$CP" -d "$T/out" tools/mapcolors/MapColors.java
OUT=$PWD/tools/mapcolors/mapcolors.json; ( cd "$T" && "${BIN}java" -cp "$CP:$T/out" MapColors ids.txt "$OUT" > java.log 2>&1 ) || { tail -20 "$T/java.log"; exit 1; }
node tools/mapcolors/gen.mjs
