import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { config } from './config.mjs';
import { db, get, all, run } from './db.mjs';
import { findStart, inspect, skip } from './builds.mjs';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const token = () => crypto.randomBytes(16).toString('hex');
const mb = (n) => `${Math.round(n / 1e6)} MB`;
export const dir = (...p) => path.join(config.dataDir, ...p);

export const EXT = {
  web: ['.zip', '.html', '.htm'], windows: ['.zip', '.exe', '.msi'], mac: ['.zip', '.dmg'],
  linux: ['.zip', '.gz', '.appimage', '.deb'], android: ['.apk'],
};

function counter(limit, message, hash) {
  let n = 0;
  const t = new Transform({
    transform(chunk, _e, cb) {
      n += chunk.length;
      if (n > limit) return cb(new UserError(message, 413));
      hash?.update(chunk);
      cb(null, chunk);
    },
  });
  t.bytes = () => n;
  return t;
}
async function checkRoom(req, limit, message) {
  const size = Number(req.headers['content-length'] || 0);
  if (size > limit) throw new UserError(message, 413);
  const s = await fsp.statfs(config.dataDir);
  if (s.bavail * s.bsize - size < config.keepFree) throw new UserError('The server is low on storage, so uploads are paused.', 507);
}
async function receive(req, limit, message) {
  await checkRoom(req, limit, message);
  const file = dir('tmp', token());
  const hash = crypto.createHash('sha256');
  const c = counter(limit, message, hash);
  try { await pipeline(req, c, fs.createWriteStream(file, { flags: 'wx' })); }
  catch (e) { await fsp.rm(file, { force: true }); throw e; }
  return { file, size: c.bytes(), sha256: hash.digest('hex') };
}

export function usedBy(userId) {
  return get(`SELECT (SELECT COALESCE(SUM(f.size),0) FROM files f JOIN games g ON g.id=f.game_id WHERE g.owner_id=?)
    + (SELECT COALESCE(SUM(s.size),0) FROM shots s JOIN games g ON g.id=s.game_id WHERE g.owner_id=?) n`, userId, userId).n;
}

/* Images: the type comes from the bytes, never from the name. SVG is refused because it can carry scripts. */
function sniff(b) {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'gif';
}
export async function saveImage(req) {
  const up = await receive(req, config.maxImage, `Pictures can be up to ${mb(config.maxImage)}.`);
  const fh = await fsp.open(up.file);
  const head = Buffer.alloc(16);
  await fh.read(head, 0, 16, 0);
  await fh.close();
  const type = sniff(head);
  if (!type) { await fsp.rm(up.file); throw new UserError('Use a PNG, JPG, WebP or GIF picture.'); }
  const name = `${token()}.${type}`;
  await fsp.rename(up.file, dir('media', name));
  return { name, size: up.size };
}
export const dropImage = (name) => name && fsp.rm(dir('media', name), { force: true });

const listZip = (zip) => new Promise((res, rej) => {
  const out = [];
  zip.on('entry', (e) => {
    out.push(e);
    if (out.length > 60000) return rej(new UserError('That zip has too many files. Leave out folders such as node_modules.'));
    zip.readEntry();
  }).on('end', () => res(out)).on('error', rej);
  zip.readEntry();
});

async function unpack(file, dest) {
  let zip;
  try {
    zip = await new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: false },
      (e, z) => (e ? rej(e) : res(z))));
    const entries = (await listZip(zip)).filter((e) => !e.fileName.endsWith('/') && !skip(e.fileName));
    if (entries.some((e) => e.isEncrypted?.())) throw new UserError('The zip has a password. Upload one without it.');
    const open = (e) => new Promise((res, rej) => zip.openReadStream(e, (er, s) => (er ? rej(er) : res(s))));
    const byName = new Map(entries.map((e) => [e.fileName, e]));
    const read = async (n) => {
      let text = '';
      for await (const part of await open(byName.get(n))) { text += part.toString('utf8'); if (text.length > 1e6) break; }
      return text;
    };
    const start = await findStart([...byName.keys()], read);
    const prefix = start.slice(0, start.lastIndexOf('/') + 1);
    const inside = entries.filter((e) => e.fileName.startsWith(prefix));
    if (inside.length > config.maxFiles) throw new UserError(`A browser game can hold up to ${config.maxFiles} files.`);
    let total = 0;
    for (const e of inside) {
      const target = path.resolve(dest, e.fileName.slice(prefix.length));
      if (!target.startsWith(dest + path.sep)) throw new UserError('The zip has a file with an unsafe path.');
      await fsp.mkdir(path.dirname(target), { recursive: true });
      // Counts real bytes, so a zip that lies about its size cannot fill the disk.
      const c = counter(config.maxUnpacked - total, `Unpacked, the game is larger than ${mb(config.maxUnpacked)}.`);
      await pipeline(await open(e), c, fs.createWriteStream(target, { flags: 'wx' }));
      total += c.bytes();
    }
    const page = start.slice(prefix.length);
    if (page !== 'index.html') {
      // Copy through a temporary name: on a Mac "Index.html" and "index.html" are the same file.
      await fsp.copyFile(path.join(dest, page), path.join(dest, '.start'));
      await fsp.rename(path.join(dest, '.start'), path.join(dest, 'index.html'));
    }
    return { size: total, ...inspect(inside.map((e) => e.fileName.slice(prefix.length)), await read(start)) };
  } catch (e) {
    if (e instanceof UserError || e.code === 'ENOSPC') throw e;
    throw new UserError('That zip could not be opened. Make it again and check that it is a normal .zip file.');
  } finally { zip?.close(); }
}

export async function saveBuild(req, game, kind, rawName) {
  if (!EXT[kind]) throw new UserError('Choose what this file is for.');
  const name = path.basename(String(rawName || '')).replace(/[^\w .()+-]/g, '_').slice(-120);
  if (!EXT[kind].includes(path.extname(name).toLowerCase()))
    throw new UserError(kind === 'web' ? 'A browser game must be a .zip or a single .html file.' : `Use one of these file types: ${EXT[kind].join(', ')}.`);
  const old = get('SELECT * FROM files WHERE game_id=? AND kind=?', game.id, kind);
  const room = config.userQuota - usedBy(game.owner_id) + (old?.size || 0);
  const cap = kind === 'web' ? config.maxWeb : config.maxUpload;
  const limit = Math.min(cap, room);
  const up = await receive(req, limit, room < cap
    ? `That would go over your ${mb(config.userQuota)} of storage.` : `This file can be up to ${mb(cap)}.`);
  try { await store(game, kind, name, room, old, up.sha256, async (tok) => {
    const size = up.size;
    if (!size) throw new UserError('That file is empty.');
    if (kind === 'web') {
      const dest = dir('builds', tok);
      await fsp.mkdir(dest);
      if (!/\.zip$/i.test(name)) {
        const page = await fsp.readFile(up.file, 'utf8');
        await findStart(['index.html'], () => page);
        await fsp.rename(up.file, path.join(dest, 'index.html'));
        return { size, ...inspect(['index.html'], page) };
      }
      const build = await unpack(up.file, dest);
      if (build.size > room) throw new UserError(`Unpacked, that would go over your ${mb(config.userQuota)} of storage.`, 413);
      return build;
    } else await fsp.rename(up.file, dir('files', tok));
    return { size };
  }); } finally { await fsp.rm(up.file, { force: true }); }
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
  const old = get("SELECT * FROM files WHERE game_id=? AND kind='web'", game.id);
  const room = config.userQuota - usedBy(game.owner_id) + (old?.size || 0);
  await checkRoom({ headers: {} }, config.maxUpload, '');
  await store(game, 'web', 'Sent from an AI tool', room, old, hash.digest('hex'), async (tok) => {
    const dest = dir('builds', tok);
    let size = 0;
    for (const f of list) {
      const target = path.join(dest, f.p);
      try { await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, f.data, { flag: 'wx' }); }
      catch (e) { if (['EEXIST', 'ENOTDIR', 'EISDIR'].includes(e.code)) throw new UserError(`${f.p} is both a file and a folder.`); throw e; }
      size += f.data.length;
    }
    if (size > room) throw new UserError(`That would go over your ${mb(config.userQuota)} of storage.`, 413);
    return { size, ...inspect(list.map((f) => f.p), index) };
  });
}

/** Writes a new version, switches the game to it, and only then removes the old one. */
async function store(game, kind, name, room, old, sha256, write) {
  const tok = token();
  try {
    const { size, engine, isolate = 0, count = 1 } = await write(tok);
    db.transaction(() => {
      if (!get('SELECT 1 FROM games WHERE id=?', game.id)) throw new UserError('This game was deleted.', 404);
      run('DELETE FROM files WHERE game_id=? AND kind=?', game.id, kind);
      run('INSERT INTO files (game_id,kind,name,token,size,sha256,created_at,isolate,count) VALUES (?,?,?,?,?,?,?,?,?)',
        game.id, kind, name, tok, size, sha256, Date.now(), isolate, count);
      if (engine) run("UPDATE games SET engine=? WHERE id=? AND (engine IN ('','html') OR (engine='other' AND ? IN ('unity','unreal','godot')))", engine, game.id, engine);
      run('UPDATE games SET updated_at=? WHERE id=?', Date.now(), game.id);
    })();
  } catch (e) {
    await dropBuild({ kind, token: tok });
    throw e;
  }
  if (old) await dropBuild(old);
}
export const dropBuild = (f) => fsp.rm(dir(f.kind === 'web' ? 'builds' : 'files', f.token), { recursive: true, force: true });

export async function deleteGame(game) {
  const files = all('SELECT kind, token FROM files WHERE game_id=?', game.id);
  const shots = all('SELECT file FROM shots WHERE game_id=?', game.id);
  run('DELETE FROM games WHERE id=?', game.id);
  await Promise.all([...files.map(dropBuild), ...shots.map((s) => dropImage(s.file)), dropImage(game.cover)]);
}
