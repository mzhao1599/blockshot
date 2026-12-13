// "Get it into Minecraft": one big button per edition (no mods needed), the mod formats under
// "More formats". Each button saves its file and shows how to install it (the exporters' *Info().steps).
// Mounted by one marked line in app.js into #slot-export; see MODULES.md.
import { exportDatapack, datapackInfo } from './export-java.js';
import { exportMcpack, mcpackInfo, exportMcstructure, mcstructureInfo } from './export-bedrock.js';
import { litematic, schem } from './nbt.js';
import { lock } from './lock.js';

const size = m => `${m.sx}x${m.sy}x${m.sz}`;
// every format: title, bytes for model m, and { file, steps, command? } for the same m
const FORMATS = {
  java: { title: 'Java Edition (no mods)', make: m => exportDatapack(m), info: m => datapackInfo(m) },
  bedrock: { title: 'Bedrock Edition', make: m => exportMcpack(m), info: m => mcpackInfo(m) },
  mcstructure: { title: 'Bedrock structure file', make: m => exportMcstructure(m), info: mcstructureInfo },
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
.ig-more .row button{font-size:14px;padding:0 6px}`;

function download(bytes, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// slot: #slot-export. getModel() -> the voxel model on show (or null).
export function mountInGame({ slot, getModel }) {
  const box = document.createElement('div');
  box.className = 'ig';
  box.innerHTML = `<style>${CSS}</style>
    <b class="ig-h" id="igH">Get it into Minecraft</b>
    <div class="row" role="group" aria-labelledby="igH">
      <button class="go" data-f="java">Java<small>datapack, no mods</small></button>
      <button class="go" data-f="bedrock">Bedrock<small>.mcpack, phone or PC</small></button>
    </div>
    <div class="ig-steps" aria-live="polite" hidden></div>
    <details class="ig-more"><summary>More formats</summary>
      <div class="row"><button data-f="mcstructure">.mcstructure</button><button data-f="litematic">.litematic</button><button data-f="schem">.schem</button></div>
    </details>`;
  slot.prepend(box);
  const steps = box.querySelector('.ig-steps'), btns = [...box.querySelectorAll('button[data-f]')];
  const para = (t, bold) => { const p = document.createElement('p'); if (bold) p.append(Object.assign(document.createElement('b'), { textContent: bold }), ': '); p.append(t); return p; };

  box.addEventListener('click', async e => {
    const b = e.target.closest('button[data-f]'), m = getModel();
    if (!b || b.disabled || !m) return;
    const f = FORMATS[b.dataset.f], info = f.info(m); // the same m for bytes, file name and the /function name
    for (const x of btns) lock(x, 'making');
    steps.hidden = false; steps.replaceChildren(para('Making your file…'));
    try {
      await new Promise(r => setTimeout(r, 30)); // let the message paint before a big build is packed
      download(await f.make(m), info.file);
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
}
