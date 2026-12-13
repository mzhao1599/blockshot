// Checks module versioning (MODULES.md "Versioned module URLs"): every module the page can load,
// statically or lazily, from the page or from the worker, gets ?v=VERSION, so a redeploy never mixes files.
// Run: node test/versions.mjs   (exit 1 on any gap)
import { readFileSync, existsSync } from 'fs';
const root = new URL('../', import.meta.url), read = f => readFileSync(new URL(f, root), 'utf8');
const html = read('index.html'), fails = [];
const listed = new Set((html.match(/const MODULES = \[([^\]]*)\]/)?.[1] || '').match(/[\w-]+/g)?.map(s => s + '.js') || []);
if (!/const VERSION = '[^']+'/.test(html)) fails.push('index.html: no VERSION constant');
if (/<script type="module" src=/.test(html)) fails.push('index.html: app.js is loaded without ?v (static module script tag)');

// every root module reachable from app.js (static imports, dynamic imports, workers)
const IMPORT = /(?:from|import\s*\(?)\s*['"]\.\/([\w-]+\.js)['"]/g; // static or dynamic relative import
const seen = new Set(), todo = ['app.js'], workers = new Set();
while (todo.length) {
  const f = todo.pop(); if (seen.has(f) || !existsSync(new URL(f, root))) continue; seen.add(f);
  const src = read(f);
  for (const [, dep] of src.matchAll(IMPORT)) todo.push(dep);
  for (const [, dep] of src.matchAll(/new URL\(\s*['"]\.\/([\w.-]+\.js)['"]/g)) { workers.add(f + ' -> ' + dep); todo.push(dep); }
}
for (const f of seen) {
  if (f.endsWith('.worker.js')) continue; // a worker has no import map; it versions its own imports
  if (!listed.has(f)) fails.push(`${f}: reachable from app.js but not in index.html MODULES (would load unversioned)`);
}
// a worker URL must carry the page's ?v (new URL('./x.worker.js' + <search>, import.meta.url))
for (const w of workers) {
  const [f, dep] = w.split(' -> ');
  const re = new RegExp(`new URL\\(\\s*['"]\\./${dep.replace('.', '\\.')}['"]\\s*,`);
  if (re.test(read(f))) fails.push(`${f}: worker ${dep} created without ?v`);
}
// inside the worker, imports must be versioned from its own URL (no import map there)
for (const f of seen) if (f.endsWith('.worker.js') && /^import .* from ['"]\.\//m.test(read(f))) fails.push(`${f}: static relative import (unversioned in a worker)`);

// modules a worker reaches through another module (core.js -> palette.js) can't carry ?v: there is no import
// map in a worker. They rely on the host's Cache-Control: no-cache (MODULES.md). Listed, not failed.
const viaWorker = new Set(), wtodo = [...seen].filter(f => f.endsWith('.worker.js'));
while (wtodo.length) {
  const f = wtodo.pop();
  for (const [, dep] of read(f).matchAll(IMPORT)) if (!viaWorker.has(dep)) { viaWorker.add(dep); wtodo.push(dep); }
}
const direct = new Set([...seen].filter(f => f.endsWith('.worker.js')).flatMap(f => [...read(f).matchAll(/import\(['"]\.\/([\w-]+\.js)['"]\s*\+/g)].map(x => x[1])));
const gap = [...viaWorker].filter(f => !direct.has(f));
if (gap.length) console.log('note: unversioned inside the worker (rely on no-cache):', gap.join(', '));
console.log(fails.length ? 'FAIL\n' + fails.join('\n') : `ok: ${seen.size} modules reachable, all versioned`);
process.exit(fails.length ? 1 : 0);
