// Writes the Bedrock map-color test (test/game-bedrock-map.sh): one of every palette block in a row, plus what Java's
// maps would draw for each (mapcolors.js, from the Java game's code). The game itself then reports the Bedrock map
// color of each block (Script API BlockMapColorComponent) and check_bedrock_map.py compares the two.
// BS_MUTATE=1 plants a fault: the expected colors of 3 blocks are swapped, so they must show up as differing.
// usage: node test/make-bedrock-map.mjs <outdir>  -> calib.mcfunction, expect.json [[x, y, z, java id, bedrock state, map color id, base rgb]]
import { BLOCKS } from '../core.js';
import { MAP_SHADES, BLOCK_MAP_COLOR } from '../mapcolors.js';
import { bedrockName, bedrockStates } from '../export-common.js';
import { writeFileSync, mkdirSync } from 'fs';

const out = process.argv[2], Y = -60, Z = 0; // Bedrock superflat: feet at -60
mkdirSync(out, { recursive: true });
const state = b => { const e = Object.entries(bedrockStates(b));
  return bedrockName(b) + (e.length ? ' [' + e.map(([k, v]) => `"${k}"=${typeof v === 'string' ? `"${v}"` : v}`).join(',') + ']' : ''); };
// Java's base map color = the HIGH shade (x255/255) of MAP_SHADES
const rows = BLOCKS.filter(b => BLOCK_MAP_COLOR[b.id]).map((b, n) => [n, Y, Z, b.id, state(b), BLOCK_MAP_COLOR[b.id], MAP_SHADES[BLOCK_MAP_COLOR[b.id]][2]]);
if (process.env.BS_MUTATE) for (const [i, j] of [[0, 50], [100, 150], [200, 250]]) [rows[i][6], rows[j][6]] = [rows[j][6], rows[i][6]];
writeFileSync(`${out}/calib.mcfunction`, rows.map(r => `setblock ${r[0]} ${r[1]} ${r[2]} ${r[4]}`).join('\n') + '\n');
writeFileSync(`${out}/expect.json`, JSON.stringify(rows));
console.log(`${rows.length} palette blocks`);
