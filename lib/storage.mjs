/* Where uploaded files live: a private Supabase bucket on the web, a folder on your own computer. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.mjs';

const base = `${config.supabaseUrl}/storage/v1`;
async function ask(method, where, { body, headers, ok = [] } = {}) {
  const json = body && !Buffer.isBuffer(body);
  const send = () => fetch(base + where, { method, headers: { ...config.supabaseHeaders, ...(json && { 'Content-Type': 'application/json' }), ...headers }, body: json ? JSON.stringify(body) : body, ...(body && { duplex: 'half' }) });
  let r = await send();
  for (let i = 0; i < 2 && (r.status === 429 || r.status >= 502); i++) { await new Promise((n) => setTimeout(n, 400 * 2 ** i)); r = await send(); }
  if (!r.ok && !ok.includes(r.status)) throw new Error(`Supabase storage ${method} ${where.split('?')[0]}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r;
}

const cloud = {
  setup: () => ask('POST', '/bucket', { body: { id: config.bucket, name: config.bucket, public: false }, ok: [400, 409] }),
  put: (key, data, type = 'application/octet-stream') => ask('POST', `/object/${config.bucket}/${key}`, { body: data, headers: { 'Content-Type': type, 'x-upsert': 'true' } }),
  async read(key, range) {
    const r = await ask('GET', `/object/authenticated/${config.bucket}/${key}`, { headers: range ? { Range: range } : {}, ok: [400, 404, 416] });
    if (r.status === 416) return { code: 416 };
    if (!r.ok) return null;
    const n = r.headers.get('content-length');
    return { code: r.status, size: n === null ? undefined : Number(n), range: r.headers.get('content-range'), body: Readable.fromWeb(r.body) };
  },
  move: (from, to) => ask('POST', '/object/move', { body: { bucketId: config.bucket, sourceKey: from, destinationKey: to } }),
  async drop(keys) { for (let i = 0; i < keys.length; i += 500) await ask('DELETE', `/object/${config.bucket}`, { body: { prefixes: keys.slice(i, i + 500) } }); },
  /** A download address that works for ten minutes, so big files do not pass through this server. */
  async link(key, name) { return `${base}${(await (await ask('POST', `/object/sign/${config.bucket}/${key}`, { body: { expiresIn: 600 } })).json()).signedURL}&download=${encodeURIComponent(name)}`; },
  /** An address that takes one file straight from the visitor's browser, so it never passes through this server. */
  async inbox(key) { return base + (await (await ask('POST', `/object/upload/sign/${config.bucket}/${key}`, { body: {} })).json()).url; },
};

const at = (key) => path.join(config.dataDir, 'objects', key);
const disk = {
  async setup() {},
  async put(key, data) { await fsp.mkdir(path.dirname(at(key)), { recursive: true }); await fsp.writeFile(at(key), data); },
  async read(key, range) {
    const st = await fsp.stat(at(key)).catch(() => null); if (!st) return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
    if (!m || !(m[1] || m[2]) || !st.size) return { code: 200, size: st.size, body: fs.createReadStream(at(key)) };
    const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2])), end = m[1] && m[2] ? Math.min(st.size - 1, Number(m[2])) : st.size - 1;
    if (start > end) return { code: 416 };
    return { code: 206, size: end - start + 1, range: `bytes ${start}-${end}/${st.size}`, body: fs.createReadStream(at(key), { start, end }) };
  },
  async move(from, to) { await fsp.mkdir(path.dirname(at(to)), { recursive: true }); await fsp.rename(at(from), at(to)); },
  async drop(keys) { for (const k of keys) { await fsp.rm(at(k), { force: true }); await fsp.rmdir(path.dirname(at(k))).catch(() => {}); } },
  async inbox(key) { return `${config.origin}/inbox/${key.split('/').pop()}?s=${stamp(key)}`; },
};
const local = crypto.randomBytes(32);
const stamp = (key) => crypto.createHmac('sha256', local).update(key).digest('hex');
/** The local stand-in for Supabase's upload address. */
export async function receiveLocal(req, name, s) {
  const key = `incoming/${name}`, want = stamp(key);
  if (config.supabaseUrl || !/^[0-9a-f]{32}$/.test(name) || s?.length !== want.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want))) return false;
  let n = 0;
  await fsp.mkdir(path.dirname(at(key)), { recursive: true });
  try {
    await pipeline(req, async function* (parts) { for await (const p of parts) { if ((n += p.length) > Math.max(config.maxWeb, config.maxUpload, config.maxImage)) throw new Error('too large'); yield p; } }, fs.createWriteStream(at(key)));
  } catch (e) { await fsp.rm(at(key), { force: true }); if (e.message === 'too large') return 413; throw e; }
  return true;
}
export const storage = config.supabaseUrl ? cloud : disk;
