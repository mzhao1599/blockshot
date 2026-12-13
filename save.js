// w17: the one way the page saves a file. The blob URL stays alive until the next save, never on a timer: iOS
// Safari asks "Download?" and reads the URL only when that is tapped, which can be long after the click.
let last = null;
export function saveFile(data, name, type = 'application/octet-stream') {
  if (last) URL.revokeObjectURL(last);
  const a = document.createElement('a');
  a.href = last = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
}
