import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { config } from './config.mjs';
import { get, all, run, tx } from './db.mjs';
import { storage } from './storage.mjs';
import { findStart, inspect, skip } from './builds.mjs';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const token = () => crypto.randomBytes(16).toString('hex');
const mb = (n) => `${Math.round(n / 1e6)} MB`;

export const EXT = {
  web: ['.zip', '.html', '.htm'], windows: ['.zip', '.exe', '.msi'], mac: ['.zip', '.dmg'],
  linux: ['.zip', '.gz', '.appimage', '.deb'], android: ['.apk'],
};
const IMAGE = ['cover', 'shot'];
const capOf = (kind) => (kind === 'web' ? config.maxWeb : IMAGE.includes(kind) ? config.maxImage : config.maxUpload);
const tooBig = (kind) => (IMAGE.includes(kind) ? `Pictures can be up to ${mb(config.maxImage)}.` : `This file can be up to ${mb(capOf(kind))}.`);

const USED = `SELECT ((SELECT COALESCE(SUM(f.size),0) FROM files f JOIN games g ON g.id=f.game_id WHERE g.owner_id=?)
  + (SELECT COALESCE(SUM(s.size),0) FROM shots s JOIN games g ON g.id=s.game_id WHERE g.owner_id=?))::float8 n`;
export const usedBy = async (userId) => (await get(USED, userId, userId)).n;

/** Checks an upload before it starts, so nobody waits for a file that would be refused. Returns its clean name. */
export async function allowUpload(game, kind, rawName, size) {
  if (!EXT[kind] && !IMAGE.includes(kind)) throw new UserError('Choose what this file is for.');
  const name = path.basename(String(rawName || '')).replace(/[^\w .()+-]/g, '_').slice(-120);
  if (EXT[kind] && !EXT[kind].includes(path.extname(name).toLowerCase()))
    throw new UserError(kind === 'web' ? 'A browser game must be a .zip or a single .html file.' : `Use one of these file types: ${EXT[kind].join(', ')}.`);
  if (size > capOf(kind)) throw new UserError(tooBig(kind), 413);
  const total = await get('SELECT ((SELECT COALESCE(SUM(size),0) FROM files) + (SELECT COALESCE(SUM(size),0) FROM shots))::float8 n');
  if (total.n + (size || 0) > config.totalQuota) throw new UserError('The site is low on storage, so uploads are paused.', 507);
  return name;
}
/** Removes files that were sent but never finished. */
export async function sweep() {
  const old = await all('DELETE FROM tickets WHERE expires_at < ? RETURNING incoming', Date.now() - 36e5);
  if (old.length) await storage.drop(old.flatMap((t) => t.incoming.split(',')));
}

/** One object in the storage has a size limit, so a larger game arrives as several, in order. */
export const partsFor = (kind, size) => (kind === 'web' ? Math.max(1, Math.ceil(size / config.maxObject)) : 1);

/** Copies an upload to this server's own disk for checking, and stops if it is larger than allowed. */
async function fetchIn(keys, kind, size) {
  const all_ = async function* () {
    for (const key of keys) {
      const r = await storage.read(key);
      if (!r?.body) throw new UserError('That file did not arrive. Try again.', 404);
      if (r.size > size) { r.body.destroy(); throw new UserError(tooBig(kind), 413); }
      yield* r.body;
    }
  };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'eternal-')), file = path.join(dir, 'in');
  const hash = crypto.createHash('sha256'); let n = 0;
  const count = new Transform({ transform(p, _e, cb) { if ((n += p.length) > size) return cb(new UserError(tooBig(kind), 413)); hash.update(p); cb(null, p); } });
  try { await pipeline(all_, count, fs.createWriteStream(file)); } catch (e) { await fsp.rm(dir, { recursive: true, force: true }); throw e; }
  return { file, dir, size: n, sha256: hash.digest('hex') };
}

/* Images: the type comes from the bytes, never from the name. SVG is refused because it can carry scripts. */
function sniff(b) {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'gif';
}
export async function saveImage(data) {
  if (data.length > config.maxImage) throw new UserError(tooBig('cover'), 413);
  const type = sniff(data);
  if (!type) throw new UserError('Use a PNG, JPG, WebP or GIF picture.');
  const name = `${token()}.${type}`;
  await storage.put(`media/${name}`, data, `image/${type === 'jpg' ? 'jpeg' : type}`);
  return { name, size: data.length };
}
export const dropImage = async (name) => { if (name) await storage.drop([`media/${name}`]); };

/** Runs `fn` over a list, a few at a time. */
async function each(list, many, fn) {
  let i = 0, bad;
  // After a failure the others finish what they hold, so nothing is still being written when the clean-up starts.
  await Promise.all(Array.from({ length: Math.min(many, list.length) }, async () => { while (i < list.length && !bad) { const at = i++; try { await fn(list[at], at); } catch (e) { bad ||= e; } } }));
  if (bad) throw bad;
}
const objectOf = (tok, n) => `builds/${tok}/${n}`;
const oneBig = (p) => new UserError(`${p} is larger than ${mb(config.maxObject)}. In your engine, turn on compression or split the data into smaller files.`, 413);

const listZip = (zip) => new Promise((res, rej) => {
  const out = [];
  zip.on('entry', (e) => {
    out.push(e);
    if (out.length > 20000) return rej(new UserError('That zip has too many files. Leave out folders such as node_modules.'));
    zip.readEntry();
  }).on('end', () => res(out)).on('error', rej);
  zip.readEntry();
});

/** Files are stored under numbers, not their own names, so any name works and none can climb out of its folder. */
async function unpack(file, tok, room) {
  let zip;
  try {
    zip = await new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: false },
      (e, z) => (e ? rej(e) : res(z))));
    const entries = (await listZip(zip)).filter((e) => !e.fileName.endsWith('/') && !skip(e.fileName));
    if (entries.some((e) => e.isEncrypted?.())) throw new UserError('The zip has a password. Upload one without it.');
    if (entries.some((e) => /[\\\0]/.test(e.fileName) || e.fileName.split('/').some((x) => x === '..' || x === '.' || x === ''))) throw new UserError('The zip has a file with an unsafe path.');
    const open = (e) => new Promise((res, rej) => zip.openReadStream(e, (er, s) => (er ? rej(er) : res(s))));
    const byName = new Map(entries.map((e) => [e.fileName, e]));
    const read = async (n) => {
      let text = '';
      for await (const part of await open(byName.get(n))) { text += part.toString('utf8'); if (text.length > 1e6) break; }
      return text;
    };
    const start = await findStart([...byName.keys()], read);
    const prefix = start.slice(0, start.lastIndexOf('/') + 1);
    const inside = [...byName.values()].filter((e) => e.fileName.startsWith(prefix));
    if (inside.length > config.maxFiles) throw new UserError(`A browser game can hold up to ${config.maxFiles} files.`);
    let size = 0;
    await each(inside, 6, async (e, n) => {
      const parts = []; let own = 0;
      // Counts real bytes, so a zip that lies about its size cannot fill the storage.
      for await (const p of await open(e)) {
        own += p.length; size += p.length;
        if (size > config.maxUnpacked) throw new UserError(`Unpacked, the game is larger than ${mb(config.maxUnpacked)}.`, 413);
        if (size > room) throw new UserError(`Unpacked, that would go over your ${mb(config.userQuota)} of storage.`, 413);
        if (own > config.maxObject) throw oneBig(path.basename(e.fileName));
        parts.push(p);
      }
      await storage.put(objectOf(tok, n), Buffer.concat(parts));
    });
    const list = inside.map((e, n) => [e.fileName.slice(prefix.length), n]), page = start.slice(prefix.length);
    if (page !== 'index.html') list.push(['index.html', list.find((f) => f[0] === page)[1]]);
    return { size, list, objects: inside.length, ...inspect(inside.map((e) => e.fileName.slice(prefix.length)), await read(start)) };
  } catch (e) {
    if (e instanceof UserError || /^Supabase/.test(e.message)) throw e;
    throw new UserError('That zip could not be opened. Make it again and check that it is a normal .zip file.');
  } finally { zip?.close(); }
}

/** Takes a finished upload out of the inbox, checks it, and puts it in its place. */
export async function finish(game, { kind, name, incoming }) {
  let up; const sent = incoming.split(',');
  try {
    up = await fetchIn(sent, kind, capOf(kind));
    if (!up.size) throw new UserError('That file is empty.');
    if (kind === 'cover') {
      const i = await saveImage(await fsp.readFile(up.file));
      await run('UPDATE games SET cover=? WHERE id=?', i.name, game.id); await dropImage(game.cover);
    } else if (kind === 'shot') {
      const i = await saveImage(await fsp.readFile(up.file));
      const added = await run('INSERT INTO shots (game_id,file,size) SELECT ?::bigint,?,?::bigint WHERE (SELECT COUNT(*) FROM shots WHERE game_id=?) < 8', game.id, i.name, i.size, game.id);
      if (!added.changes) { await dropImage(i.name); throw new UserError('You can add up to 8 pictures.'); }
    } else await store(game, kind, name, up.sha256, async (tok, room) => {
      if (up.size > room) throw new UserError(`That would go over your ${mb(config.userQuota)} of storage.`, 413);
      if (kind !== 'web') { await storage.move(incoming, `files/${tok}`); return { size: up.size }; }
      if (/\.zip$/i.test(name)) return unpack(up.file, tok, room);
      const page = await fsp.readFile(up.file);
      await findStart(['index.html'], () => page.toString('utf8'));
      await storage.put(objectOf(tok, 0), page);
      return { size: up.size, objects: 1, list: [['index.html', 0]], ...inspect(['index.html'], page.toString('utf8')) };
    });
  } finally {
    if (up) await fsp.rm(up.dir, { recursive: true, force: true });
    await storage.drop(sent).catch((e) => console.error('inbox', e.message));
  }
}

/** Browser games sent as text by an AI tool. */
export async function saveFiles(game, files) {
  if (!Array.isArray(files) || !files.length) throw new UserError('Send at least one file.');
  if (files.length > 500) throw new UserError('Send up to 500 files this way, or upload a zip.');
  const seen = new Set(), hash = crypto.createHash('sha256');
  const list = files.map((f) => {
    const p = typeof f?.path === 'string' ? f.path.replace(/^\.\//, '') : '';
    if (!p || p.length > 200 || /[\\\0]/.test(p) || p.split('/').some((x) => !x || x === '.' || x === '..')) throw new UserError(`This file path cannot be used: ${String(f?.path).slice(0, 80)}`);
    if (seen.has(p.toLowerCase())) throw new UserError(`Two files are called ${p}.`);
    if (typeof f.content !== 'string') throw new UserError(`${p} has no content.`);
    seen.add(p.toLowerCase());
    const data = Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8');
    hash.update(p).update(data);
    return { p, data };
  });
  const index = list.find((f) => f.p === 'index.html')?.data.toString('utf8');
  if (index === undefined) throw new UserError('One file must be called index.html, at the top level.');
  await findStart(list.map((f) => f.p), (n) => list.find((f) => f.p === n).data.toString('utf8')).then((p) => { if (p !== 'index.html') throw new UserError(`Send only the files inside ${p.slice(0, p.lastIndexOf('/') + 1)}, with index.html at the top level.`); });
  if (list.some((f) => list.some((o) => o.p.startsWith(f.p + '/')))) throw new UserError('One path is both a file and a folder.');
  await store(game, 'web', 'Sent from an AI tool', hash.digest('hex'), async (tok, room) => {
    const size = list.reduce((n, f) => n + f.data.length, 0);
    if (size > room) throw new UserError(`That would go over your ${mb(config.userQuota)} of storage.`, 413);
    await each(list, 6, (f, n) => storage.put(objectOf(tok, n), f.data));
    return { size, objects: list.length, list: list.map((f, n) => [f.p, n]), ...inspect(list.map((f) => f.p), index) };
  });
}

/** Writes a new version, switches the game to it, and only then removes the old one. */
async function store(game, kind, name, sha256, write) {
  const tok = token(); let old, objects = config.maxFiles;
  const before = await get('SELECT size FROM files WHERE game_id=? AND kind=?', game.id, kind);
  const room = config.userQuota - await usedBy(game.owner_id) + (before?.size || 0);
  try {
    const b = await write(tok, room); objects = b.objects || 0;
    old = await tx(async (t) => {
      await t.get('SELECT 1 FROM users WHERE id=? FOR UPDATE', game.owner_id); // two uploads at once cannot both use the last space
      if (!await t.get('SELECT 1 FROM games WHERE id=? FOR UPDATE', game.id)) throw new UserError('This game was deleted.', 404);
      const last = await t.get('SELECT * FROM files WHERE game_id=? AND kind=?', game.id, kind);
      await t.run('DELETE FROM files WHERE game_id=? AND kind=?', game.id, kind);
      if ((await t.get(USED, game.owner_id, game.owner_id)).n + b.size > config.userQuota) throw new UserError(`That would go over your ${mb(config.userQuota)} of storage.`, 413);
      await t.run('INSERT INTO files (game_id,kind,name,token,size,sha256,created_at,count) VALUES (?,?,?,?,?,?,?,?)',
        game.id, kind, name, tok, b.size, sha256, Date.now(), b.count || 1);
      if (b.list) await t.run('INSERT INTO build_files (token,path,n) SELECT ?, x->>0, (x->>1)::int FROM json_array_elements(?::json) x', tok, JSON.stringify(b.list));
      if (b.engine) await t.run("UPDATE games SET engine=? WHERE id=? AND (engine IN ('','html') OR (engine='other' AND ? IN ('unity','unreal','godot')))", b.engine, game.id, b.engine);
      await t.run('UPDATE games SET updated_at=? WHERE id=?', Date.now(), game.id);
      return last;
    });
  } catch (e) {
    await dropBuild({ kind, token: tok, count: objects }).catch((x) => console.error('cleanup', x.message));
    throw e;
  }
  if (old) await dropBuild(old);
}
export const dropBuild = (f) => storage.drop(f.kind === 'web' ? Array.from({ length: f.count }, (_, n) => objectOf(f.token, n)) : [`files/${f.token}`]);

export async function deleteGame(game) {
  const files = await all('SELECT kind, token, count FROM files WHERE game_id=?', game.id);
  const shots = await all('SELECT file FROM shots WHERE game_id=?', game.id);
  const sent = await all('SELECT incoming FROM tickets WHERE game_id=?', game.id);
  await run('DELETE FROM games WHERE id=?', game.id);
  await Promise.all([...files.map(dropBuild), ...shots.map((s) => dropImage(s.file)), dropImage(game.cover), sent.length && storage.drop(sent.flatMap((t) => t.incoming.split(',')))]);
}
