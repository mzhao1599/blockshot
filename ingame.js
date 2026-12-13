// "Get it into Minecraft": one big button per edition (no mods needed), the mod formats under
// "More formats". Each button saves its file and shows how to install it (the exporters' *Info().steps).
// Mounted by one marked line in app.js into #slot-export; see MODULES.md.
import { litematic, schem } from './nbt.js';
import { lock } from './lock.js';
import { saveFile } from './save.js'; // w17: one download helper
import { TARGETS, savedTarget, saveTarget } from './gamever.js';
import { modelNeeds } from './export-common.js';

// the no-mod exporters load on the first click, not at boot (most visitors never export)
const java = () => import('./export-java.js'), bedrock = () => import('./export-bedrock.js');

const size = m => `${m.sx}x${m.sy}x${m.sz}`;
// every format: title, bytes for model m, and { file, steps, command? } for the same m (both may be async)
const FORMATS = {
  java: { title: 'Java Edition (no mods)', make: async m => (await java()).exportDatapack(m), info: async m => (await java()).datapackInfo(m) },
  bedrock: { title: 'Bedrock Edition', make: async m => (await bedrock()).exportMcpack(m), info: async m => (await bedrock()).mcpackInfo(m) },
  mcstructure: { title: 'Bedrock structure file', make: async m => (await bedrock()).exportMcstructure(m), info: async m => (await bedrock()).mcstructureInfo(m) },
  litematic: { title: 'Litematica mod (Java)', make: litematic, info: m => ({ file: `blockshot-${size(m)}.litematic`, steps: [
    'Needs the Litematica mod (Fabric).',
    'Put the file in the "schematics" folder inside your .minecraft folder.',
    'In the game press M, then Load Schematics, pick it and press Load. It shows as a see-through guide to build over. The front faces south.',
  ] }) },
  schem: { title: 'WorldEdit, FAWE or Axiom', make: schem, info: m => ({ file: `blockshot-${size(m)}.schem`, command: `//schem load blockshot-${size(m)}`, steps: [
    'Needs WorldEdit, FAWE or Axiom.',
    'Put the file in the WorldEdit "schematics" folder (config/worldedit/schematics, or plugins/WorldEdit/schematics on a server).',
    `In the game type //schem load blockshot-${size(m)} then //paste. The front faces south.`,
  ] }) },
};

const CSS = `
.ig{display:flex;flex-direction:column;gap:8px}
.ig-h{font-size:15px}
.ig .row button small{display:block;font-size:12px;font-weight:400;line-height:1.2}
.ig .row button{min-height:52px;line-height:1.2;padding:4px 8px}
.ig-steps{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:14px}
.ig-steps p{margin:0 0 6px}.ig-steps ol{margin:0;padding-left:20px}.ig-steps li{margin:4px 0}
.ig-steps code{font-size:13px;word-break:break-all;background:var(--bg);padding:1px 4px;border-radius:4px}
.ig-steps button{width:auto;min-height:36px;margin-top:6px}
.ig-more summary{cursor:pointer;font-size:14px;color:var(--mute);padding:4px 0}
.ig-more .row button{font-size:14px;padding:0 6px}
.ig-ver{display:flex;flex-direction:column;gap:4px}
.ig-up{margin:0;font-size:14px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.ig-up button{width:auto;min-height:36px;padding:0 10px}`;

// slot: #slot-export. getModel() -> the voxel model on show (or null). onTarget(): the "Which Minecraft" pick
// changed (#mcver; app.js rebuilds). smoothable() -> the build has slabs and stairs on (the upgrade offer only then).
// Returns refresh(busy): call whenever the model or the pick changes; busy = a rebuild for the new pick is on its
// way, so the buttons wait for it (a tap meanwhile would save the build for the old pick).
export function mountInGame({ slot, getModel, onTarget = () => {}, smoothable = () => true }) {
  const box = document.createElement('div');
  box.className = 'ig';
  box.innerHTML = `<style>${CSS}</style>
    <b class="ig-h" id="igH">Get it into Minecraft</b>
    <label class="ig-ver">Which Minecraft do you play?<select id="mcver">${Object.entries(TARGETS).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}</select></label>
    <div class="row" role="group" aria-labelledby="igH">
      <button class="go" data-f="java">Java<small class="ig-jv">datapack, no mods</small></button>
      <button class="go" data-f="bedrock">Bedrock<small>.mcpack, phone or PC</small></button>
    </div>
    <p class="ig-up" hidden><span>Have Java 26.3 or newer?</span><button type="button">Use smoother edges</button></p>
    <div class="ig-steps" aria-live="polite" hidden></div>
    <details class="ig-more"><summary>More formats</summary>
      <div class="row"><button data-f="mcstructure">.mcstructure</button><button data-f="litematic">.litematic</button><button data-f="schem">.schem</button></div>
    </details>`;
  slot.prepend(box);
  const steps = box.querySelector('.ig-steps'), btns = [...box.querySelectorAll('button[data-f]')];
  const sel = box.querySelector('#mcver'), up = box.querySelector('.ig-up'), jv = box.querySelector('.ig-jv');
  sel.value = savedTarget();
  const pick = t => { sel.value = t; saveTarget(t); steps.hidden = true; onTarget(t); };
  sel.addEventListener('change', () => pick(sel.value));
  up.querySelector('button').addEventListener('click', () => pick('java-26')); // the same build with 26.3's concrete and wool slabs
  function refresh(busy = false) {
    const m = getModel(), t = TARGETS[sel.value];
    for (const x of btns) lock(x, 'retarget', busy);
    // the version comes from the model's own cells (modelNeeds), never from the pick: the label matches pack.mcmeta
    jv.textContent = busy ? 'updating for your game…' : m ? `datapack, works on ${modelNeeds(m).java} and newer` : 'datapack, no mods';
    up.hidden = !t || t.bedrock || t.java === '26.3' || !smoothable();
  }
  const para = (t, bold) => { const p = document.createElement('p'); if (bold) p.append(Object.assign(document.createElement('b'), { textContent: bold }), ': '); p.append(t); return p; };

  box.addEventListener('click', async e => {
    const b = e.target.closest('button[data-f]'), m = getModel();
    if (!b || b.disabled || !m) return;
    const f = FORMATS[b.dataset.f]; // the same m for bytes, file name and the /function name
    for (const x of btns) lock(x, 'making');
    steps.hidden = false; steps.replaceChildren(para('Making your file…'));
    try {
      const info = await f.info(m);
      await new Promise(r => setTimeout(r, 30)); // let the message paint before a big build is packed
      saveFile(await f.make(m), info.file);
      const ol = document.createElement('ol');
      for (const s of info.steps) ol.append(Object.assign(document.createElement('li'), { textContent: s }));
      steps.replaceChildren(para(`saved ${info.file}. Now:`, f.title), ol);
      if (info.command) {
        const copy = Object.assign(document.createElement('button'), { textContent: 'Copy the command' });
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(info.command); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed: type it'; }
        };
        steps.append(para(Object.assign(document.createElement('code'), { textContent: info.command }), 'Command'), copy);
      }
    } catch (err) {
      console.error(err); steps.replaceChildren(para('Could not make that file: ' + (err.message || err)));
    } finally { for (const x of btns) lock(x, 'making', false); }
  });
  refresh();
  return { refresh };
}
