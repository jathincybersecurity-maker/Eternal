const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* Game page: the game loads only when you press play. */
const stage = $('[data-stage]');
if (stage) {
  const full = $('[data-full]');
  const start = () => {
    const f = document.createElement('iframe');
    f.src = stage.dataset.src; f.title = 'Game';
    f.allow = 'fullscreen; autoplay; gamepad';
    // No allow-same-origin: the game cannot reach this site or another game. It has no storage either, so this page keeps its saves.
    const shelf = 'save:' + stage.dataset.hit.split('/')[3];
    try { f.name = `{"eternal":${localStorage.getItem(shelf) || '{}'}}`; } catch {}
    addEventListener('message', (e) => {
      if (e.source !== f.contentWindow || e.data?.eternal !== 'save' || typeof e.data.data !== 'string' || e.data.data.length > 500_000) return;
      try { localStorage.setItem(shelf, e.data.data); } catch {}
    });
    f.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-orientation-lock allow-forms allow-modals');
    const wait = $('.wait', stage); wait.hidden = false;
    f.addEventListener('load', () => { wait.hidden = true; f.focus(); });
    $('.slot', stage).replaceChildren(f);
    stage.classList.add('open'); if (full) full.disabled = false;
    fetch(stage.dataset.hit, { method: 'POST' }).catch(() => {});
  };
  if ('autoPlay' in stage.dataset) start(); else $('[data-play]').addEventListener('click', start, { once: true });
  full?.addEventListener('click', () => { const f = $('iframe', stage); (f.requestFullscreen || f.webkitRequestFullscreen)?.call(f); f.focus(); });
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-copy]'); if (!b) return;
  const was = b.dataset.was ||= b.innerHTML;
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { b.textContent = 'Select it and copy by hand'; }
  setTimeout(() => { b.innerHTML = was; }, 2000);
});

for (const f of $$('[data-auto]')) { $('button', f).hidden = true; f.addEventListener('change', () => f.requestSubmit()); }

/* Uploads: one file goes as it is; a folder is packed into a zip here first. */
const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
async function crcOf(file) {
  let c = 0xffffffff;
  const r = file.stream().getReader();
  for (let p; !(p = await r.read()).done;) for (const b of p.value) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const SKIP = /(^|\/)(node_modules|\.git|__MACOSX)\/|(^|\/)(\.DS_Store|Thumbs\.db)$/;
async function pack(list, onStep) {
  const parts = [], central = []; let at = 0;
  for (const [i, { path, file }] of list.entries()) {
    onStep(i, list.length);
    const name = new TextEncoder().encode(path), crc = await crcOf(file);
    const head = (sig, extra) => { const v = new DataView(new ArrayBuffer(extra ? 46 : 30)), o = extra ? 2 : 0; v.setUint32(0, sig, true); if (extra) v.setUint16(4, 20, true); v.setUint16(4 + o, 20, true); v.setUint16(6 + o, 0x800, true); v.setUint16(12 + o, 33, true); v.setUint32(14 + o, crc, true); v.setUint32(18 + o, file.size, true); v.setUint32(22 + o, file.size, true); v.setUint16(26 + o, name.length, true); if (extra) v.setUint32(42, at, true); return v; };
    central.push(head(0x02014b50, true), name); parts.push(head(0x04034b50), name, file);
    at += 30 + name.length + file.size;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, list.length, true); end.setUint16(10, list.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...central, end]);
}
async function walk(entry, base = '') {
  const path = base + entry.name;
  if (SKIP.test(path + (entry.isDirectory ? '/' : ''))) return [];
  if (entry.isFile) return [{ path, file: await new Promise((ok, no) => entry.file(ok, no)) }];
  const reader = entry.createReader(), out = [];
  for (let some; (some = await new Promise((ok, no) => reader.readEntries(ok, no))).length;) for (const e of some) out.push(...await walk(e, path + '/'));
  return out;
}

const big_ = (n) => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
let sending = 0;
const details = $('[data-details]');
let dirty = false;
addEventListener('beforeunload', (e) => { if (sending || dirty) e.preventDefault(); });

/** Shows the new state without reloading, so half-written details are never lost. */
async function refresh() {
  const r = await fetch(location.pathname), next = new DOMParser().parseFromString(await r.text(), 'text/html');
  for (const el of $$('[data-live]')) { const n = $(`[data-live="${el.dataset.live}"]`, next); if (n) el.replaceWith(document.adoptNode(n)); }
  ready();
}
function begin(box, what) {
  const bar = $('progress', box), row = $('.sending', box), say = $('.say', box), inputs = $$('input', box);
  const tell = (text, bad) => { say.textContent = text; say.classList.toggle('bad', !!bad); };
  const max = Number(box.dataset.max);
  let x, stopped = false;
  const over = (text, bad) => { sending--; row.hidden = true; box.classList.remove('busy'); for (const i of inputs) { i.disabled = false; i.value = ''; } if (text) tell(text, bad); };
  sending++; row.hidden = false; bar.removeAttribute('value'); box.classList.add('busy'); for (const i of inputs) i.disabled = true;
  $('[data-stop]', box).hidden = false; $('[data-stop]', box).onclick = () => { stopped = true; x?.abort(); over('Upload cancelled.'); };
  (async () => {
    let body = what.file, name = what.file?.name;
    if (what.list) {
      const list = what.list.filter((f) => !SKIP.test(f.path));
      const total = list.reduce((n, f) => n + f.file.size, 0);
      if (!list.length) return over('That folder is empty.', true);
      if (total > max) return over(`That folder is ${big_(total)}. The limit is ${big_(max)}.`, true);
      if (list.length > 20000) return over('That folder has too many files.', true);
      body = await pack(list, (i, n) => tell(`Packing ${i + 1} of ${n} files`)); name = `${what.name || 'game'}.zip`;
      if (stopped) return;
    }
    if (body.size > max) return over(`That file is ${big_(body.size)}. The limit is ${big_(max)}.`, true);
    const t0 = performance.now();
    // Ask where the file should go, send it straight to the storage, then have it checked.
    const answer = async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(), { say: d.error || 'The upload failed. Try again.' }); return d; };
    const to = await answer(await fetch(`${box.dataset.upload}?name=${encodeURIComponent(name)}&size=${body.size}`, { method: 'POST' }));
    if (stopped) return;
    const send = (n) => { // a large game goes in parts, one after the other
    const at = n * to.part, total = body.size;
    x = new XMLHttpRequest(); x.open('PUT', to.puts[n]);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => {
      const loaded = Math.min(total, at + e.loaded), secs = (performance.now() - t0) / 1000, left = Math.round((total - loaded) / (loaded / secs));
      bar.value = loaded / total * 100;
      if (loaded < total) tell(`${big_(loaded)} of ${big_(total)}${secs > 2 ? `, about ${left > 90 ? `${Math.round(left / 60)} minutes` : `${left} seconds`} left` : ''}`);
    };
    x.onload = async () => {
      if (x.status !== 200) return over(x.status === 413 ? `That file is over the limit of ${big_(max)}.` : 'The upload failed. Try again.', true);
      if (stopped) return;
      if (n + 1 < to.puts.length) return send(n + 1);
      bar.removeAttribute('value'); $('[data-stop]', box).hidden = true; tell('Unpacking and checking');
      try { await answer(await fetch(to.finish, { method: 'POST' })); }
      catch (e) { return over(e.say || 'The connection dropped while the file was being checked. Reload the page to see if it arrived.', true); }
      over('Uploaded.');
      try { await refresh(); } catch { tell('Uploaded. Reload the page to see it.'); return; }
      const same = $(`[data-upload="${box.dataset.upload}"] .say`); if (same) same.textContent = 'Uploaded.';
    };
    x.onerror = () => over('The upload stopped. Check your connection and try again.', true);
    x.send(to.puts.length > 1 ? body.slice(at, at + to.part) : body);
    };
    send(0);
  })().catch((e) => stopped || over(e.say || 'Those files could not be read. Try again, or zip them first.', true));
}
function ready() {
  for (const box of $$('[data-upload]')) {
    if (box.dataset.ready) continue; box.dataset.ready = '1';
    for (const input of $$('input[type=file]', box)) input.addEventListener('change', () => {
      if (!input.files.length) return;
      if (input.webkitdirectory) { const list = [...input.files].map((file) => ({ path: file.webkitRelativePath, file })); begin(box, { list, name: list[0].path.split('/')[0] }); }
      else begin(box, { file: input.files[0] });
    });
    const folder = $('[data-folder]', box);
    if (folder && 'webkitdirectory' in document.createElement('input') && !matchMedia('(pointer: coarse)').matches) folder.hidden = false;
    if (!('drop' in box.dataset)) continue;
    let depth = 0;
    box.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; box.classList.add('over'); });
    box.addEventListener('dragleave', () => { if (!--depth) box.classList.remove('over'); });
    box.addEventListener('dragover', (e) => e.preventDefault());
    box.addEventListener('drop', async (e) => {
      e.preventDefault(); depth = 0; box.classList.remove('over');
      if (box.classList.contains('busy')) return;
      const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
      const files = [...e.dataTransfer.files];
      if (files.length === 1 && !entries[0]?.isDirectory) return begin(box, { file: files[0] });
      try { const list = (await Promise.all(entries.map((x) => walk(x)))).flat(); if (list.length) begin(box, { list, name: entries.length === 1 ? entries[0].name : 'game' }); }
      catch { $('.say', box).textContent = 'Those files could not be read. Zip them first.'; }
    });
  }
}
ready();
// A file dropped beside the box should not replace the page.
if ($('[data-drop]')) for (const t of ['dragover', 'drop']) addEventListener(t, (e) => e.preventDefault());

/* The tile at the side follows what you type. */
if (details) {
  const note = $('[data-dirty]'), pre = $('[data-preview]');
  details.addEventListener('input', (e) => {
    dirty = true; note.hidden = false;
    for (const el of $$(`[data-p="${e.target.name}"]`)) el.textContent = e.target.value;
    if (e.target.name === 'colour') {
      const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(e.target.value.slice(i, i + 2), 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
      pre.style.setProperty('--box', e.target.value); pre.style.setProperty('--box-ink', .2126 * r + .7152 * g + .0722 * b > .18 ? '#0c2328' : '#ffffff');
    }
  });
  details.addEventListener('submit', () => { dirty = false; });
}

/* Pictures open in a viewer; arrow keys move, Escape closes. */
const viewer = $('.viewer');
if (viewer) {
  const links = $$('.shots a'); let i = 0;
  const go = (d) => { i = (i + d + links.length) % links.length; const im = $('img', viewer); im.src = links[i].href; im.alt = $('img', links[i]).alt; $('p', viewer).textContent = `${i + 1} of ${links.length}`; };
  links.forEach((a, n) => a.addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); i = n; go(0); viewer.showModal(); }));
  viewer.addEventListener('click', (e) => { const s = e.target.dataset?.step; if (s) go(Number(s)); else if (e.target === viewer || 'close' in e.target.dataset) viewer.close(); });
  viewer.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); go(d); } });
  if (links.length < 2) for (const b of $$('[data-step]', viewer)) b.hidden = true;
}

/* The picture you pick grows into the game page. */
// Browsers skip the effect when a page is busy or hidden; that is fine and not an error.
const calm = (e) => { for (const k of ['ready', 'finished']) e.viewTransition?.[k].catch(() => {}); };
addEventListener('pagereveal', calm);
addEventListener('pageswap', (e) => {
  calm(e);
  const to = e.viewTransition && e.activation?.entry?.url && new URL(e.activation.entry.url).pathname;
  const pick = to && ($$('[data-g]').find((x) => x.dataset.g === to));
  if (pick) pick.style.viewTransitionName = 'box';
});

/* Close the account menu when you click elsewhere or press Escape. */
const menu = $('.menu');
if (menu) {
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.open = false; $('summary', menu).focus(); } });
}
