// A button several parts of the page can switch off for their own reasons (live mirror on, a clip
// being made, depth not ready yet). It is enabled only while no reason holds it, so one part letting
// go never re-enables a button another part still needs off.
const held = new WeakMap();
export function lock(el, reason, on = true) {
  let s = held.get(el);
  if (!s) held.set(el, s = new Set());
  if (on) s.add(reason); else s.delete(reason);
  el.disabled = s.size > 0;
}
