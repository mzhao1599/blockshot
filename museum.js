// Museum tray (W11): "Add to my museum" keeps the current build; one download per edition places every kept build
// on its own pedestal with a sign. Kept builds survive a reload (IndexedDB, best effort; blocks saved by id).
import { canAdd, exportMuseumDatapack, exportMuseumMcpack, museumDatapackInfo, museumMcpackInfo, toStored, fromStored, MUSEUM_MAX_ITEMS } from './export-museum.js';
import { lock } from './lock.js';

const CSS = `#museumTray{list-style:none;margin:6px 0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
#museumTray li{position:relative;width:76px}
#museumTray img{width:76px;height:57px;object-fit:cover;border-radius:6px;display:block;background:var(--line)}
#museumTray input{width:100%;box-sizing:border-box;font:12px Inter,system-ui,sans-serif;border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--ink);padding:2px 4px;margin-top:2px}
#museumTray button{position:absolute;top:2px;right:2px;width:24px;min-height:24px;height:24px;padding:0;border-radius:12px;font-size:14px;line-height:1}
#museum small,#museumHow{color:var(--mute);display:block;font-size:14px}
#museumHow{margin:6px 0;padding-left:20px}`;

// tiny IndexedDB key-value: one record holds the whole museum
const idb = (mode, fn) => new Promise((ok, no) => {
  const r = indexedDB.open('blockshot-museum', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => no(r.error);
  r.onsuccess = () => { const t = r.result.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => { r.result.close(); ok(q?.result); }; t.onerror = () => no(t.error); };
});

export function mountMuseum({ slot, getModel, getTitle, getThumb }) {
  document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`);
  const box = document.createElement('div');
  box.id = 'museum';
  box.innerHTML = `<button id="museumAdd" title="Keep this build; download all your kept builds at once, each on a pedestal with a sign">Add to my museum</button>
<div id="museumBox" hidden>
  <ul id="museumTray" aria-label="Builds in my museum"></ul>
  <div class="row"><button class="go" id="museumJava">Museum: Java</button><button class="go" id="museumBedrock">Museum: Bedrock</button></div>
  <ol id="museumHow" hidden></ol>
</div>
<small id="museumMsg" role="status"></small>`;
  slot.append(box);
  const $ = id => box.querySelector('#' + id), items = [];
  const msg = t => { $('museumMsg').textContent = t; };

  // the saved form of a build is made once (models never change); a rename only swaps the title
  const save = async () => { try { await idb('readwrite', s => s.put(items.map(it => ({ ...(it.stored ??= toStored(it)), title: it.title })), 'items')); } catch (e) { console.warn('museum not saved', e); } };
  function draw() {
    $('museumBox').hidden = !items.length;
    $('museumHow').hidden = true; // steps belong to the last download
    $('museumAdd').textContent = items.length ? `Add to my museum (${items.length} of ${MUSEUM_MAX_ITEMS})` : 'Add to my museum';
    const ul = $('museumTray');
    ul.replaceChildren(...items.map((it, k) => {
      const li = document.createElement('li'), img = new Image(), t = document.createElement('input'), x = document.createElement('button');
      img.src = it.thumb || ''; img.alt = '';
      t.value = it.title; t.maxLength = 40; t.placeholder = `Build ${k + 1}`; t.setAttribute('aria-label', 'Sign text for this build');
      t.addEventListener('change', () => { it.title = t.value.trim(); save(); });
      x.textContent = '×'; x.title = 'Remove from my museum'; x.setAttribute('aria-label', `Remove ${it.title || 'build ' + (k + 1)}`);
      x.addEventListener('click', () => { items.splice(k, 1); draw(); save(); msg(''); });
      li.append(img, t, x);
      return li;
    }));
  }

  $('museumAdd').addEventListener('click', () => {
    const m = getModel();
    if (items.some(it => it.model === m)) return msg('This build is already in your museum.');
    const c = canAdd(items, m);
    if (!c.ok) return msg(c.reason);
    let thumb = null;
    try { thumb = getThumb(); } catch (e) { console.warn('museum thumb', e); }
    items.push({ model: m, title: (getTitle() || '').slice(0, 40), thumb });
    draw(); save();
    msg(items.length === 1 ? 'Kept. Make more builds and add them too, then download your museum.' : `Kept. ${items.length} builds in your museum.`);
  });

  async function download(make, info) {
    const both = [$('museumJava'), $('museumBedrock')]; // lock.js: live mode may hold them off too (w5b-infra)
    for (const b of both) lock(b, 'making');
    msg('Packing your museum…'); $('museumHow').hidden = true;
    try {
      const bytes = await make(items), inf = info(items), a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      a.download = inf.file;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg('Downloaded. To place your museum:');
      const how = $('museumHow'); how.replaceChildren(...inf.steps.map(s => Object.assign(document.createElement('li'), { textContent: s }))); how.hidden = false;
    } catch (e) { console.error(e); msg('Could not pack the museum. Try removing a build.'); }
    finally { for (const b of both) lock(b, 'making', false); }
  }
  $('museumJava').addEventListener('click', () => download(exportMuseumDatapack, museumDatapackInfo));
  $('museumBedrock').addEventListener('click', () => download(exportMuseumMcpack, museumMcpackInfo));

  (async () => { // kept builds from an earlier visit (before any build of this visit exists)
    try {
      const saved = await idb('readonly', s => s.get('items'));
      const back = (saved || []).map(fromStored).filter(Boolean);
      if (back.length) { items.push(...back); draw(); }
      if (saved && back.length < saved.length) msg('Some kept builds use blocks this site no longer has, so they were left out.');
    } catch (e) { console.warn('museum not loaded', e); }
  })();
}
