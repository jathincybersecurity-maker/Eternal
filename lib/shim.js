/* Put at the top of every game page. A sandboxed game has no storage, and many games stop when they ask for it.
   This gives them localStorage, sessionStorage and cookies that work. The page around the game keeps localStorage.
   It also points addresses from the top, such as "/sky.png", at the game's own folder. */
(() => {
  try { if (window.localStorage) return; } catch { /* sandboxed */ }
  const make = (data, changed) => {
    const has = (k) => Object.prototype.hasOwnProperty.call(data, k);
    const api = { getItem: (k) => has(k) ? data[k] : null, setItem: (k, v) => { data[k] = String(v); changed(); }, removeItem: (k) => { delete data[k]; changed(); },
      clear: () => { for (const k of Object.keys(data)) delete data[k]; changed(); }, key: (n) => Object.keys(data)[n] ?? null };
    return new Proxy(data, {
      get: (_, k) => k === 'length' ? Object.keys(data).length : has(k) ? data[k] : api[k],
      set: (_, k, v) => { api.setItem(k, v); return true; }, deleteProperty: (_, k) => { api.removeItem(k); return true; },
    });
  };
  let saved = {}, timer;
  try { const s = JSON.parse(window.name); if (s && s.eternal) saved = s.eternal; } catch { /* first visit */ }
  const send = () => { clearTimeout(timer); timer = 0; const all = JSON.stringify(saved); window.name = `{"eternal":${all}}`; parent.postMessage({ eternal: 'save', data: all }, '*'); };
  const put = (name, value) => Object.defineProperty(window, name, { value, configurable: true });
  put('localStorage', make(saved, () => { timer ||= setTimeout(send, 200); }));
  put('sessionStorage', make({}, () => {}));
  // Only asking for this one throws here. Unity's loader copes with a browser that lacks it, but not with the error.
  put('caches', undefined);
  addEventListener('pagehide', () => { if (timer) send(); });
  let cookies = {};
  Object.defineProperty(document, 'cookie', { configurable: true, get: () => Object.entries(cookies).map((c) => c.join('=')).join('; '),
    set: (c) => { const [k, ...v] = String(c).split(';')[0].split('='); cookies[k.trim()] = v.join('='); } });
  const home = /^\/g\d+-[0-9a-f]+\/[0-9a-f]+/.exec(location.pathname)?.[0]; if (!home) return;
  const fix = (u) => { const t = typeof u === 'string' || u instanceof URL ? String(u).replace(location.origin + '/', '/') : u; return typeof t === 'string' && /^\/(?!\/)/.test(t) && !t.startsWith(home + '/') ? home + t : u; };
  const { fetch: get, Audio: Sound } = window, { open } = XMLHttpRequest.prototype, { setAttribute } = Element.prototype;
  window.fetch = (u, o) => get(fix(u), o);
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { return open.call(this, m, fix(u), ...rest); };
  window.Audio = function (u) { return u === undefined ? new Sound() : new Sound(fix(u)); }; window.Audio.prototype = Sound.prototype;
  Element.prototype.setAttribute = function (n, v) { return setAttribute.call(this, n, /^(src|href)$/i.test(n) ? fix(v) : v); };
  for (const [T, k] of [[HTMLImageElement, 'src'], [HTMLMediaElement, 'src'], [HTMLSourceElement, 'src'], [HTMLScriptElement, 'src'], [HTMLLinkElement, 'href']]) {
    const d = Object.getOwnPropertyDescriptor(T.prototype, k);
    Object.defineProperty(T.prototype, k, { ...d, set(v) { d.set.call(this, fix(v)); } });
  }
})();
