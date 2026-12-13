// w5b-infra: which Minecraft the visitor plays ("My Minecraft" picker). A target decides which blocks and half
// blocks a build may use; the exporters then read what the finished model needs (modelNeeds in export-common.js),
// never the picker, so a kept or older build still exports correctly. Pure: the worker and Node tests import it.
// Each Java bucket uses its OLDEST version, so every game in the bucket has every block (1.21.x = 1.21: pale oak
// and resin came in 1.21.4, so they are "newest" only). Bedrock: every palette id was named by a Bedrock Dedicated
// Server 1.26.70 (W7), so Bedrock gets every block, but no concrete/wool half blocks (Java 26.x only).
import { available } from './palette.js';

// Labels say "X or newer": a build for a bucket loads on its oldest version and every later one (w17: finding 1).
export const TARGETS = {
  'java-1.20': { label: 'Java 1.20.1 or newer (most compatible)', java: '1.20.1' },
  'java-1.21': { label: 'Java 1.21 or newer', java: '1.21' },
  'java-26': { label: 'Java 26.3 or newer (smoothest edges)', java: '26.3' },
  bedrock: { label: 'Bedrock (phone, Windows, console)', java: '26.3', bedrock: true },
};
// w17: the most compatible bucket, so a download works for every Java player by default (a 26.3 default gave 1.21
// players a pack their game refuses). Newer blocks are one tap away in the export sheet ("smoother edges").
export const DEFAULT_TARGET = 'java-1.20';
// A target id, or a plain Java version string ('1.20.1', what the Node tests and old callers pass).
export const target = t => TARGETS[t] || { java: t || '1.20.1' };
// Block b may be used for target t.
export const blockOk = (t, b) => available(b, target(t).java);
// Half blocks h (shapes.js HALF entry) may be used for target t.
export const halfOk = (t, h) => !!h && available(h, target(t).java) && !(h.javaOnly && target(t).bedrock);

// Java data pack format of the first release of each version a block can need (from the server jars'
// version.json: 1.20.1 = 15, 1.21.1 = 48 (same as 1.21), 26.3 = 121; 1.21.4 = 61 from the 1.21.4 release notes).
const PACK_OF = [['26.3', 121], ['1.21.4', 61], ['1.21', 48], ['1.20.1', 15]];
export const packFormat = ver => (PACK_OF.find(([v]) => available({ since: v }, ver)) || [, 15])[1];

const KEY = 'blockshot:mc';
export function savedTarget() {
  try { const t = localStorage.getItem(KEY); if (TARGETS[t]) return t; } catch { /* storage off */ }
  return DEFAULT_TARGET;
}
export function saveTarget(t) { try { localStorage.setItem(KEY, t); } catch { /* storage off */ } }
