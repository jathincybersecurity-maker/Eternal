import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { config, ROOT } from './lib/config.mjs';
import { get, all, run, close } from './lib/db.mjs';
import { storage, receiveLocal } from './lib/storage.mjs';
import { addSamples, removeSamples } from './lib/samples.mjs';
import * as A from './lib/auth.mjs';
import * as U from './lib/uploads.mjs';
import * as V from './lib/views.mjs';
import * as E from './lib/editor.mjs';
import { ENGINES } from './lib/builds.mjs';
import { answer } from './lib/mcp.mjs';

const { UserError } = U;
const gzip = promisify(zlib.gzip);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain; charset=utf-8', xml: 'text/xml' };
const extOf = (f) => path.extname(f).slice(1).toLowerCase();

/** Sends one stored file on to the visitor, piece by piece. */
async function sendObject(req, res, key, headers = {}) {
  const f = await storage.read(key, req.headers.range);
  if (!f) throw new UserError('Not found', 404);
  if (f.code === 416) { res.writeHead(416); return res.end(); }
  res.writeHead(f.code, { 'Accept-Ranges': 'bytes', ...headers, ...(f.size !== undefined && { 'Content-Length': f.size }), ...(f.range && { 'Content-Range': f.range }) });
  if (req.method === 'HEAD') { f.body.destroy(); return res.end(); }
  await pipeline(f.body, res).catch(() => {}); // the visitor left
}
function inside(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new UserError('Not found', 404);
  return p;
}

/* ---------- Uploaded games: another site, no cookies, and every game in a sandbox of its own ---------- */
// All games share one address, so the browser is told to give each its own empty identity ("sandbox" without
// allow-same-origin). A game can then reach neither this site nor another game, however it is opened.
const GAME_CSP = `sandbox allow-scripts allow-pointer-lock allow-orientation-lock allow-forms allow-modals; frame-ancestors ${config.origin}`;
// That identity has no storage. This gives the game a stand-in; the page around it keeps the saves.
const SHIM = '<script>' + fs.readFileSync(path.join(ROOT, 'lib/shim.js'), 'utf8').replace(/^\/\*.*?\*\/\s*/s, '').trim() + '</script>';
// Changes whenever the way games are served does, so browsers do not keep an old copy.
const shimTag = crypto.createHash('sha256').update(SHIM + GAME_CSP + serveGame).digest('hex').slice(0, 8);
const GAME = /^\/g(\d{1,15})-([0-9a-f]{18})\/([0-9a-f]{8})\/(.*)$/;
async function serveGame(req, res, url) {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new UserError('Not allowed', 405);
  const m = GAME.exec(url.pathname);
  if (!m) {
    // React and Vite ask for "/assets/x.js". The page that asked says which game that belongs to.
    let from; try { from = new URL(req.headers.referer); } catch {}
    const g = from?.host === config.gamesHost && GAME.exec(from.pathname);
    if (!g || GAME.test(url.pathname)) throw new UserError('Not found', 404);
    res.writeHead(307, { Location: `/g${g[1]}-${g[2]}/${g[3]}${url.pathname}${url.search}`, 'Cache-Control': 'no-store', Vary: 'Referer', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    return res.end();
  }
  const f = await get(`SELECT f.token FROM games g JOIN files f ON f.game_id=g.id AND f.kind='web' JOIN users u ON u.id=g.owner_id
    WHERE g.id=? AND g.share_key=? AND g.status<>'removed' AND u.suspended=0`, m[1], m[2]);
  // A game may not install a service worker: it could go on running after the game is taken down.
  if (!f?.token.startsWith(m[3]) || req.headers['service-worker']) throw new UserError('Not found', 404);
  let rel = decodeURIComponent(m[4]);
  if (rel.includes('\0')) throw new UserError('Not found', 404);
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const page = !extOf(rel) && /text\/html/.test(req.headers.accept || ''); // a page address made by a router
  const has = new Map((await all('SELECT path, n FROM build_files WHERE token=? AND path IN (?,?,?,?)', f.token, rel, rel + '.gz', rel + '.br', page ? 'index.html' : rel)).map((x) => [x.path, x.n]));
  // Sometimes only the compressed copy was uploaded.
  const file = [rel, rel + '.gz', rel + '.br', 'index.html'].find((x) => has.has(x));
  if (!file) throw new UserError('Not found', 404);
  const h = { ETag: `"${f.token}-${shimTag}"`, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': GAME_CSP,
    // The full address, because the redirect above needs it. It tells other sites nothing the game could not send itself.
    'Referrer-Policy': 'unsafe-url',
    'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
    // The network near the player keeps a copy for five minutes. That is also how long a taken-down game can linger.
    ...(!page && { 'Vercel-CDN-Cache-Control': 'max-age=300' }) };
  if (req.headers['if-none-match'] === h.ETag) { res.writeHead(304, h); return res.end(); }
  // Engines ship files that are already compressed: Unity as x.wasm.gz, Unreal 4 as x.wasmgz.
  let name = file;
  const packed = /^(.+)\.(gz|br)$/i.exec(file) || /^(.+\.(?:wasm|js|data|mem|symbols))(gz)$/i.exec(file);
  if (packed) { name = packed[1]; h['Content-Encoding'] = packed[2].toLowerCase() === 'br' ? 'br' : 'gzip'; delete req.headers.range; }
  h['Content-Type'] = TYPES[extOf(name)] || 'application/octet-stream';
  // Plain game data is the bulk of every play and is no use without its page, so it is kept for a day.
  if (h['Content-Type'] === 'application/octet-stream') h['Vercel-CDN-Cache-Control'] = 'max-age=86400';
  const key = `builds/${f.token}/${has.get(file)}`;
  if (packed || !/^html?$/i.test(extOf(name))) return sendObject(req, res, key, h);
  const o = await storage.read(key); if (!o) throw new UserError('Not found', 404);
  const parts = []; for await (const p of o.body) parts.push(p);
  const src = Buffer.concat(parts).toString('latin1'); // keeps every byte, whatever the page's own encoding is
  const at = /<head[^>]*>/i.exec(src) || /<html[^>]*>/i.exec(src) || /<!doctype[^>]*>/i.exec(src), i = at ? at.index + at[0].length : 0;
  // Addresses from the top, as React and Vite write them, are pointed at this game here. The redirect above catches the rest.
  const rest = src.slice(i).replace(/(\s(?:src|href)=["']?)\/(?!\/)/gi, `$1/g${m[1]}-${m[2]}/${m[3]}/`);
  const out = Buffer.from(src.slice(0, i) + SHIM + rest, 'latin1');
  res.writeHead(200, { ...h, 'Content-Length': out.length }); res.end(req.method === 'HEAD' ? undefined : out);
}

/* ---------- Site ---------- */
const CARD = `SELECT g.*, u.username, u.display_name,
  (SELECT AVG(stars)::float8 FROM ratings r WHERE r.game_id=g.id) avg, (SELECT COUNT(*) FROM ratings r WHERE r.game_id=g.id) votes,
  EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') web, (SELECT string_agg(kind, ',') FROM files f WHERE f.game_id=g.id) kinds
  FROM games g JOIN users u ON u.id=g.owner_id`;
const LIVE = `g.status='live' AND u.suspended=0`;
// A few votes should not beat many: pull small samples toward 3 stars.
const RATED = `(SELECT (SUM(stars)+9.0)/(COUNT(*)+3) FROM ratings r WHERE r.game_id=g.id)`;
const HOT = `(SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND h.kind IN ('play','download') AND h.day > ?)`;
const weekAgo = () => Math.floor(Date.now() / 864e5) - 7;
const PER = 24;

const routes = [];
const on = (method, pattern, fn, opt = {}) => routes.push({ method, fn, ...opt,
  re: new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => n === 'id' || n === 'sub' ? `(?<${n}>\\d{1,15})` : `(?<${n}>[\\w.-]+)`) + '$') });
const signedIn = { auth: true }, admins = { auth: true, admin: true };

const show = (c, title, body, extra = {}) => {
  c.res.writeHead(extra.code || 200, { 'Content-Type': TYPES.html, 'Cache-Control': 'no-store' });
  c.res.end(V.page({ title, user: c.user, body, note: c.url.searchParams.get('ok'), path: c.url.pathname, ...extra }));
};
const go = (c, to, cookie) => { c.res.writeHead(303, { Location: to, ...(cookie && { 'Set-Cookie': cookie }) }); c.res.end(); };
const json = (c, data, code = 200) => { c.res.writeHead(code, { 'Content-Type': 'application/json' }); c.res.end(JSON.stringify(data)); };
// Only paths on this site: "//evil.com" and "/\evil.com" are both refused.
const safeNext = (n) => (/^\/(?![/\\])[\w\-/.?=&%]*$/.test(n || '') ? n : '/');
const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
const missing = () => { throw new UserError('This page does not exist, or it was taken down.', 404); };
const slow = async (c, what, max, min) => { if (!(await A.allow(`${what}|${c.user?.id || A.ipOf(c.req)}`, max, min))) throw new UserError('Too many tries. Wait a few minutes and try again.', 429); };

async function readBody(req, max, message) {
  if (Number(req.headers['content-length'] || 0) > max) throw new UserError(message, 413);
  const parts = []; let n = 0;
  for await (const p of req) { if ((n += p.length) > max) throw new UserError(message, 413); parts.push(p); }
  return Buffer.concat(parts).toString('utf8');
}
const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readBody(req, 100_000, 'That is too much text.')));

on('GET', '/', async (c) => {
  const games = await all(`${CARD} WHERE ${LIVE} ORDER BY ${HOT} DESC, g.published_at DESC LIMIT 60`, weekAgo());
  const total = (await get(`SELECT COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE}`)).n;
  const genres = await all(`SELECT g.genre, COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY g.genre ORDER BY n DESC, g.genre`);
  show(c, '', V.home({ games, total, genres }), { wide: true });
});
on('GET', '/random', async (c) => {
  const g = await get(`SELECT g.slug FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} ORDER BY EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') DESC, random() LIMIT 1`);
  go(c, g ? `/g/${g.slug}` : '/');
});
on('GET', '/upload', async (c) => show(c, 'Upload your game', c.user ? E.newGame({ v: { engine: c.url.searchParams.get('engine') } }) : V.upload()));
on('GET', '/games', async (c) => {
  const p = c.url.searchParams;
  const f = { q: text(p.get('q'), 80), genre: V.GENRES[p.get('genre')] ? p.get('genre') : '', on: V.KINDS[p.get('on')] ? p.get('on') : '', made: ENGINES[p.get('made')] ? p.get('made') : '',
    tag: text(p.get('tag'), 24).toLowerCase(), sort: ['new', 'rated'].includes(p.get('sort')) ? p.get('sort') : '', page: Math.max(1, Math.min(9999, parseInt(p.get('page')) || 1)) };
  const where = [LIVE], a = [];
  for (const w of f.q.split(/\s+/).filter(Boolean).slice(0, 6)) {
    const like = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(g.title ILIKE ? ESCAPE '\\' OR g.tagline ILIKE ? ESCAPE '\\' OR u.display_name ILIKE ? ESCAPE '\\' OR u.username ILIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM tags t WHERE t.game_id=g.id AND t.tag ILIKE ? ESCAPE '\\'))`);
    a.push(like, like, like, like, like);
  }
  if (f.genre) { where.push('g.genre=?'); a.push(f.genre); }
  if (f.made) { where.push('g.engine=?'); a.push(f.made); }
  if (f.on) { where.push('EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind=?)'); a.push(f.on); }
  if (f.tag) { where.push('EXISTS(SELECT 1 FROM tags t WHERE t.game_id=g.id AND t.tag=?)'); a.push(f.tag); }
  const w = where.join(' AND ');
  const total = (await get(`SELECT COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${w}`, ...a)).n;
  const pages = Math.max(1, Math.ceil(total / PER)); f.page = Math.min(f.page, pages);
  const order = { new: 'g.published_at DESC', rated: `${RATED} DESC, g.published_at DESC`, '': `${HOT} DESC, g.published_at DESC` }[f.sort];
  const games = await all(`${CARD} WHERE ${w} ORDER BY ${order} LIMIT ${PER} OFFSET ?`, ...a, ...(f.sort ? [] : [weekAgo()]), (f.page - 1) * PER);
  const tags = await all(`SELECT t.tag, COUNT(*) n FROM tags t JOIN games g ON g.id=t.game_id JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT 24`);
  const genres = await all(`SELECT g.genre, COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY g.genre ORDER BY n DESC, g.genre`);
  show(c, f.q ? `Search: ${f.q}` : 'Games', V.browse({ games, total, f, pages, tags, genres }), { q: f.q });
});

const findGame = async (c, slug) => {
  const g = await get(`${CARD} WHERE g.slug=?`, slug);
  const staff = g && c.user && (c.user.id === g.owner_id || c.user.is_admin);
  if (!g || (!staff && (g.status !== 'live' || (await get('SELECT suspended s FROM users WHERE id=?', g.owner_id)).s))) missing();
  return g;
};
const showGame = async (c, g, extra = {}) => {
  const uid = c.user?.id || 0;
  show(c, g.title, V.game({ g, user: c.user, files: await all('SELECT * FROM files WHERE game_id=? ORDER BY kind', g.id), shots: await all('SELECT * FROM shots WHERE game_id=?', g.id),
    tags: await all('SELECT tag FROM tags WHERE game_id=?', g.id),
    comments: await all(`SELECT c.*, u.username, u.display_name FROM comments c JOIN users u ON u.id=c.user_id WHERE c.game_id=? AND u.suspended=0 ORDER BY c.id DESC LIMIT 200`, g.id),
    mine: (await get('SELECT stars FROM ratings WHERE game_id=? AND user_id=?', g.id, uid))?.stars, follows: !!(await get('SELECT 1 FROM follows WHERE user_id=? AND creator_id=?', uid, g.owner_id)),
    plays: (await get(`SELECT COUNT(*) n FROM hits WHERE game_id=? AND kind='play'`, g.id)).n,
    others: await all(`${CARD} WHERE ${LIVE} AND g.id<>? ORDER BY g.genre=? DESC, ${HOT} DESC, g.published_at DESC LIMIT 22`, g.id, g.genre, weekAgo()), ...extra }), { code: extra.error ? 400 : 200 });
};
on('GET', '/g/:slug', async (c) => { const g = await findGame(c, c.p.slug); if (g.status === 'live' && c.user?.id !== g.owner_id) await A.hit(c.req, g.id, 'view'); await showGame(c, g); });
// The direct link. While a game waits for its first review it opens only with the secret part of the link.
on('GET', '/play/:slug', async (c) => {
  const g = await get(`${CARD} WHERE g.slug=? AND u.suspended=0`, c.p.slug);
  const f = g && await get(`SELECT * FROM files WHERE game_id=? AND kind='web'`, g.id);
  if (!f || !(g.status === 'live' || (g.status === 'pending' && c.url.searchParams.get('k') === g.share_key))) missing();
  c.res.writeHead(200, { 'Content-Type': TYPES.html, 'Cache-Control': 'no-store', ...(g.status !== 'live' && { 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'same-origin' }) });
  c.res.end(V.playPage({ g, f }));
});
on('POST', '/g/:slug/comment', async (c) => {
  const g = await findGame(c, c.p.slug), body = text((await readForm(c.req)).body, 2000);
  if (!body) return await showGame(c, g, { error: 'Write something first.' });
  if (!(await A.allow(`comment|${c.user.id}`, 8, 5))) return await showGame(c, g, { error: 'You are posting very fast. Wait a few minutes.', draft: body });
  await run('INSERT INTO comments (game_id,user_id,body,created_at) VALUES (?,?,?,?)', g.id, c.user.id, body, Date.now());
  go(c, `/g/${g.slug}?ok=commented#comments`);
}, signedIn);
on('POST', '/comments/:id/delete', async (c) => {
  const m = (await get('SELECT c.*, g.slug, g.owner_id FROM comments c JOIN games g ON g.id=c.game_id WHERE c.id=?', c.p.id)) || missing();
  if (![m.user_id, m.owner_id].includes(c.user.id) && !c.user.is_admin) missing();
  await run('DELETE FROM comments WHERE id=?', m.id); go(c, `/g/${m.slug}?ok=uncommented#comments`);
}, signedIn);
on('POST', '/g/:slug/rate', async (c) => {
  const g = await findGame(c, c.p.slug), n = Number((await readForm(c.req)).stars);
  if (g.owner_id === c.user.id) throw new UserError('You cannot rate your own game.', 403);
  if (![1, 2, 3, 4, 5].includes(n)) throw new UserError('Choose 1 to 5 stars.');
  await run('INSERT INTO ratings VALUES (?,?,?) ON CONFLICT (game_id, user_id) DO UPDATE SET stars=excluded.stars', g.id, c.user.id, n);
  go(c, `/g/${g.slug}?ok=rated`);
}, signedIn);
on('POST', '/g/:slug/report', async (c) => {
  const g = await findGame(c, c.p.slug), f = await readForm(c.req);
  await slow(c, 'report', 10, 60);
  if (!(await get('SELECT 1 FROM reports WHERE game_id=? AND user_id=? AND open=1', g.id, c.user.id)))
    await run('INSERT INTO reports (game_id,user_id,reason,detail,created_at) VALUES (?,?,?,?,?)', g.id, c.user.id, text(f.reason, 80) || 'No reason given', text(f.detail, 1000), Date.now());
  go(c, `/g/${g.slug}?ok=reported`);
}, signedIn);
on('POST', '/api/games/:id/play', async (c) => { const g = await get(`SELECT owner_id FROM games WHERE id=? AND status='live'`, c.p.id); if (g && g.owner_id !== c.user?.id) await A.hit(c.req, Number(c.p.id), 'play'); json(c, {}); });
on('GET', '/download/:id', async (c) => {
  const f = (await get(`SELECT f.*, g.slug FROM files f JOIN games g ON g.id=f.game_id WHERE f.id=? AND f.kind<>'web'`, c.p.id)) || missing();
  const g = await findGame(c, f.slug);
  if (g.status === 'live' && c.user?.id !== g.owner_id) await A.hit(c.req, g.id, 'download');
  if (storage.link) return go(c, await storage.link(`files/${f.token}`, f.name));
  await sendObject(c.req, c.res, `files/${f.token}`, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'private, no-cache' });
});

const findUser = async (name) => (await get('SELECT * FROM users WHERE lower(username)=lower(?) AND suspended=0', name)) || missing();
on('GET', '/u/:name', async (c) => {
  const who = await findUser(c.p.name);
  show(c, who.display_name, V.profile({ who, user: c.user, games: await all(`${CARD} WHERE ${LIVE} AND g.owner_id=? ORDER BY g.published_at DESC`, who.id),
    followers: (await get('SELECT COUNT(*) n FROM follows WHERE creator_id=?', who.id)).n, follows: !!(await get('SELECT 1 FROM follows WHERE user_id=? AND creator_id=?', c.user?.id || 0, who.id)) }));
});
on('POST', '/u/:name/follow', async (c) => {
  const who = await findUser(c.p.name), back = (await readForm(c.req)).back;
  if (who.id !== c.user.id && !(await run('DELETE FROM follows WHERE user_id=? AND creator_id=?', c.user.id, who.id)).changes) await run('INSERT INTO follows VALUES (?,?) ON CONFLICT DO NOTHING', c.user.id, who.id);
  go(c, back ? safeNext(back) : `/u/${who.username}`);
}, signedIn);
on('GET', '/following', async (c) => show(c, 'Following', V.following({ count: (await get('SELECT COUNT(*) n FROM follows WHERE user_id=?', c.user.id)).n,
  games: (await all(`${CARD} JOIN follows fo ON fo.creator_id=g.owner_id AND fo.user_id=? WHERE ${LIVE} ORDER BY g.published_at DESC LIMIT 48`, c.user.id)) })), signedIn);

on('GET', '/signup', async (c) => c.user ? go(c, '/') : show(c, 'Sign up', V.signup({ next: c.url.searchParams.get('next') || '' })));
on('POST', '/signup', async (c) => {
  const f = await readForm(c.req), v = { username: text(f.username, 40), email: text(f.email, 201).toLowerCase() };
  const fail = (error) => show(c, 'Sign up', V.signup({ v, error, next: f.next }), { code: 400 });
  if (!/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/i.test(v.username)) return fail('Usernames are 3 to 24 letters, numbers or hyphens.');
  if (/^(admin|administrator|support|staff|moderator|help|official|system|root)$/i.test(v.username)) return fail('That username is reserved. Choose another.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) || v.email.length > 200) return fail('That email address does not look right.');
  if ((f.password || '').length < 10 || f.password.length > 200) return fail('Use a password with at least 10 characters.');
  if (f.password.toLowerCase().includes(v.username.toLowerCase())) return fail('Your password should not contain your username.');
  await slow(c, 'signup', 10, 60);
  if (await get('SELECT 1 FROM users WHERE lower(username)=lower(?)', v.username)) return fail('That username is taken. Choose another.');
  if (await get('SELECT 1 FROM users WHERE lower(email)=?', v.email)) return fail('That email already has an account. Sign in instead.');
  const login = await A.createLogin(v.email, f.password);
  if (login.refused) return fail(login.refused);
  let u;
  try { u = await get('INSERT INTO users (username,email,auth_id,password,display_name,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id', v.username, v.email, login.auth_id, login.password, v.username, Date.now()); }
  finally { if (!u) await A.dropLogin(login.auth_id); } // someone took the name a moment ago
  if (!u) return fail('That username is taken. Choose another.');
  go(c, safeNext(f.next), await A.startSession(u.id));
});
on('GET', '/login', async (c) => c.user ? go(c, '/') : show(c, 'Sign in', V.login({ next: c.url.searchParams.get('next') || '' })));
on('POST', '/login', async (c) => {
  const f = await readForm(c.req), name = text(f.username, 200);
  const fail = (error, code) => show(c, 'Sign in', V.login({ v: { username: name }, error, next: f.next }), { code });
  if (!(await A.allow(`login|${A.ipOf(c.req)}`, 30, 15)) || !(await A.allow(`login|${name.toLowerCase()}`, 10, 15))) return fail('Too many tries. Wait 15 minutes and try again.', 429);
  const u = await get('SELECT * FROM users WHERE lower(username)=lower(?) OR lower(email)=lower(?)', name, name);
  if (!(await A.checkPassword(String(f.password || '').slice(0, 200), u, A.ipOf(c.req)))) return fail('That username or password is not right.', 400);
  if (u.suspended) return fail('This account is suspended.', 403);
  go(c, safeNext(f.next), await A.startSession(u.id));
});
on('POST', '/logout', async (c) => go(c, '/', await A.endSession(c.req)));
on('GET', '/settings', async (c) => show(c, 'Settings', V.settings({ user: c.user })), signedIn);
on('POST', '/settings', async (c) => {
  const f = await readForm(c.req), name = text(f.display_name, 40).replace(/\n/g, ' ');
  if (!name) return show(c, 'Settings', V.settings({ user: c.user, error: 'Your name cannot be empty.' }), { code: 400 });
  await run('UPDATE users SET display_name=?, bio=? WHERE id=?', name, text(f.bio, 600), c.user.id); go(c, '/settings?ok=saved');
}, signedIn);
on('POST', '/settings/password', async (c) => {
  const f = await readForm(c.req), fail = (error) => show(c, 'Settings', V.settings({ user: c.user, error }), { code: 400 });
  await slow(c, 'password', 10, 15);
  if (!(await A.checkPassword(String(f.old || '').slice(0, 200), c.user, A.ipOf(c.req)))) return fail('Your current password is not right.');
  if ((f.password || '').length < 10 || f.password.length > 200) return fail('Use a new password with at least 10 characters.');
  const refused = await A.setPassword(c.user, f.password); if (refused) return fail(refused);
  await run('DELETE FROM sessions WHERE user_id=?', c.user.id); await run('DELETE FROM api_keys WHERE user_id=?', c.user.id);
  go(c, '/settings?ok=password', await A.startSession(c.user.id));
}, signedIn);

on('GET', '/dashboard', async (c) => show(c, 'My games', E.dashboard({ used: await U.usedBy(c.user.id), games: (await all(`SELECT g.*, EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') web, (SELECT AVG(stars)::float8 FROM ratings r WHERE r.game_id=g.id) avg, (SELECT COUNT(*) FROM ratings r WHERE r.game_id=g.id) votes,
  (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='view') views, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='play') plays, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='download') downloads
  FROM games g WHERE owner_id=? ORDER BY updated_at DESC`, c.user.id)) })), signedIn);
const own = async (c) => (await get('SELECT * FROM games WHERE id=? AND owner_id=?', c.p.id, c.user.id)) || missing();
const details = (f) => ({ title: text(f.title, 60).replace(/\n/g, ' '), tagline: text(f.tagline, 120).replace(/\n/g, ' '), description: text(f.description, 8000), controls: text(f.controls, 600),
  genre: V.GENRES[f.genre] ? f.genre : 'other', shape: V.SHAPES[f.shape] ? f.shape : 'wide', touch: f.touch ? 1 : 0, engine: ENGINES[f.engine] ? f.engine : '', colour: /^#[0-9a-f]{6}$/i.test(f.colour) ? f.colour : '#2742c9' });
const saveTags = async (id, s) => { await run('DELETE FROM tags WHERE game_id=?', id); for (const t of new Set(text(s, 200).toLowerCase().split(',').map((x) => x.replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim().slice(0, 24)).filter(Boolean).slice(0, 8))) await run('INSERT INTO tags VALUES (?,?) ON CONFLICT DO NOTHING', id, t); };
on('GET', '/dashboard/new', async (c) => go(c, '/upload' + c.url.search));
on('POST', '/dashboard/new', async (c) => {
  const f = await readForm(c.req), d = details(f);
  if (!d.title) return show(c, 'New game', E.newGame({ v: d, error: 'Give your game a title.' }), { code: 400 });
  go(c, `/dashboard/${await createGame(c, d, f.tags)}?ok=created`);
}, signedIn);
const newKey = () => crypto.randomBytes(9).toString('hex');
async function createGame(c, d, tags) {
  await slow(c, 'create', 20, 60);
  const base = d.title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';
  let slug = base; for (let i = 2; await get('SELECT 1 FROM games WHERE slug=?', slug); i++) slug = `${base}-${i}`;
  const now = Date.now();
  const { id } = await get(`INSERT INTO games (owner_id,slug,title,tagline,description,controls,genre,shape,touch,engine,colour,created_at,updated_at,share_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
    c.user.id, slug, d.title, d.tagline, d.description, d.controls, d.genre, d.shape, d.touch, d.engine, d.colour, now, now, newKey());
  await saveTags(id, tags);
  return id;
}
const edit = async (c, g, extra = {}) => show(c, g.title, E.editor({ user: c.user, g, tags: (await all('SELECT tag FROM tags WHERE game_id=?', g.id)).map((t) => t.tag).join(', '),
  files: await all('SELECT * FROM files WHERE game_id=?', g.id), shots: await all('SELECT * FROM shots WHERE game_id=?', g.id), ...extra }), { code: extra.error ? 400 : 200 });
on('GET', '/dashboard/:id', async (c) => await edit(c, await own(c)), signedIn);
on('POST', '/dashboard/:id', async (c) => {
  const g = await own(c), f = await readForm(c.req), d = details(f);
  if (!d.title) return await edit(c, { ...g, ...d }, { tags: f.tags, error: 'Give your game a title.' });
  await saveDetails(g.id, d, f.tags); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);
async function saveDetails(id, d, tags) {
  await run('UPDATE games SET title=?,tagline=?,description=?,controls=?,genre=?,shape=?,touch=?,engine=?,colour=?,updated_at=? WHERE id=?', d.title, d.tagline, d.description, d.controls, d.genre, d.shape, d.touch, d.engine, d.colour, Date.now(), id);
  await saveTags(id, tags);
}
async function publish(g, user) {
  if (g.status === 'removed') throw new UserError('A reviewer took this game down, so it cannot be published.', 409);
  if (g.status !== 'draft') return g.status;
  if (!(await get('SELECT 1 FROM files WHERE game_id=?', g.id))) throw new UserError('Add a game file first.');
  const status = user.trusted || user.is_admin ? 'live' : 'pending';
  await run('UPDATE games SET status=?, mod_note=?, published_at=COALESCE(published_at,?) WHERE id=?', status, '', status === 'live' ? Date.now() : null, g.id);
  return status;
}
on('POST', '/dashboard/:id/publish', async (c) => {
  const g = await own(c);
  go(c, `/dashboard/${g.id}?ok=${(await publish(g, c.user)) === 'live' ? 'published' : 'pending'}`);
}, signedIn);
// A new key also closes the game's own address, not only its page.
const hide = async (id) => await run(`UPDATE games SET status='draft', share_key=? WHERE id=? AND status IN ('live','pending')`, newKey(), id);
on('POST', '/dashboard/:id/hide', async (c) => { const g = await own(c); await hide(g.id); go(c, `/dashboard/${g.id}?ok=hidden`); }, signedIn);
on('POST', '/dashboard/:id/delete', async (c) => { await U.deleteGame(await own(c)); go(c, '/dashboard?ok=deleted'); }, signedIn);
const needsFile = async (g) => { if (['live', 'pending'].includes(g.status) && !(await get('SELECT 1 FROM files WHERE game_id=?', g.id))) await run(`UPDATE games SET status='draft' WHERE id=?`, g.id); };
on('POST', '/dashboard/:id/files/:sub/delete', async (c) => {
  const g = await own(c), f = (await get('SELECT * FROM files WHERE id=? AND game_id=?', c.p.sub, g.id)) || missing();
  await run('DELETE FROM files WHERE id=?', f.id); await needsFile(g); await U.dropBuild(f); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);
on('POST', '/dashboard/:id/shots/:sub/delete', async (c) => {
  const g = await own(c), s = (await get('SELECT * FROM shots WHERE id=? AND game_id=?', c.p.sub, g.id)) || missing();
  await run('DELETE FROM shots WHERE id=?', s.id); await U.dropImage(s.file); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);

/* An upload has three steps, because a file is too big to pass through this server:
   1. ask here for an address, 2. send the file there, straight to the storage, 3. come back with the ticket to have it checked. */
async function startUpload(c, g, kind, name, size) {
  await slow(c, 'upload', 120, 60);
  const clean = await U.allowUpload(g, kind, name, size), incoming = Array.from({ length: U.partsFor(kind, size) }, () => `incoming/${U.token()}`);
  await U.sweep();
  const ticket = await A.makeTicket(g.id, kind, clean, incoming.join(','), 60);
  return { name: clean, puts: await Promise.all(incoming.map(storage.inbox)), part: config.maxObject, finish: `${config.origin}/upload/${ticket}` };
}
on('POST', '/api/games/:id/uploads/:kind', async (c) => {
  const g = await own(c), u = await startUpload(c, g, c.p.kind, c.url.searchParams.get('name'), Number(c.url.searchParams.get('size')) || 0);
  json(c, { puts: u.puts, part: u.part, finish: u.finish });
}, signedIn);

/* ---------- AI tools ---------- */
const connect = async (c, extra = {}) => show(c, 'Connect AI tools', V.connect({ keys: await all('SELECT * FROM api_keys WHERE user_id=? ORDER BY id DESC', c.user.id), ...extra }));
on('GET', '/connect', async (c) => await connect(c), signedIn);
on('POST', '/connect', async (c) => {
  const name = text((await readForm(c.req)).name, 40).replace(/\n/g, ' ') || 'My AI tool';
  await slow(c, 'key', 10, 60);
  if ((await get('SELECT COUNT(*) n FROM api_keys WHERE user_id=?', c.user.id)).n >= 10) throw new UserError('You can have up to 10 keys. Remove one first.');
  await connect(c, { fresh: (await A.makeKey(c.user.id, name)) });
}, signedIn);
on('POST', '/connect/:id/delete', async (c) => { await run('DELETE FROM api_keys WHERE id=? AND user_id=?', c.p.id, c.user.id); go(c, '/connect?ok=unkeyed'); }, signedIn);

const linksOf = async (g) => {
  const web = await get(`SELECT 1 FROM files WHERE game_id=? AND kind='web'`, g.id);
  return { play_link: web && ['live', 'pending'].includes(g.status) ? V.playLink(g) : null, page: g.status === 'live' ? `${config.origin}/g/${g.slug}` : null, edit: `${config.origin}/dashboard/${g.id}` };
};
const report = async (id) => {
  const g = await get('SELECT * FROM games WHERE id=?', id);
  return { game_id: g.id, title: g.title, status: g.status, made_with: ENGINES[g.engine] || null, ...await linksOf(g), ...(g.mod_note && { reviewer_note: g.mod_note }),
    note: { live: 'Live. Anyone can play it with the link.', pending: 'The play link works now for anyone who has it. The game is listed on the site after its first review.', draft: 'Private draft. Publish it to get a play link.', removed: 'Taken down by a reviewer.' }[g.status] };
};
async function runTool(c, name, a) {
  const mine = async () => (await get('SELECT * FROM games WHERE id=? AND owner_id=?', Number.isSafeInteger(Number(a.game_id)) ? Number(a.game_id) : 0, c.user.id)) || (() => { throw new UserError('You have no game with that id. Use list_my_games.', 404); })();
  const files = async (g) => { await slow(c, 'upload', 120, 60); await U.allowUpload(g, 'web', 'game.zip'); await U.saveFiles(g, a.files); };
  const make = async () => { const d = details(a); if (!d.title) throw new UserError('Give the game a title.'); return await createGame(c, d, a.tags); };
  switch (name) {
    case 'list_my_games': {
      const list = await all(`SELECT g.id, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='play') plays, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='download') downloads FROM games g WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100`, c.user.id), out = [];
      for (const g of list) out.push({ ...await report(g.id), plays: g.plays, downloads: g.downloads });
      return out;
    }
    case 'create_game': return await report(await make());
    case 'deploy_game': {
      const id = await make(), g = await get('SELECT * FROM games WHERE id=?', id);
      try { await files(g); } catch (e) { await U.deleteGame(g); throw e; } // no empty draft left behind
      await publish(g, c.user); return await report(id);
    }
    case 'update_game': {
      const g = await mine(), tags = a.tags ?? (await all('SELECT tag FROM tags WHERE game_id=?', g.id)).map((t) => t.tag).join(',');
      const given = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== null && v !== undefined));
      const d = details({ ...g, ...given }); if (!d.title) throw new UserError('The title cannot be empty.');
      await saveDetails(g.id, d, tags); return await report(g.id);
    }
    case 'upload_files': { const g = await mine(); await files(g); return await report(g.id); }
    case 'get_upload_link': {
      const g = await mine(), kind = a.kind === 'picture' ? 'shot' : a.kind;
      const u = await startUpload(c, g, kind, text(a.filename, 120), 0), q = (x) => `"${x}"`;
      return { command: `curl --fail-with-body -T ${q(`PATH/TO/${u.name}`)} -H "Content-Type: application/octet-stream" ${q(u.puts[0])} && curl --fail-with-body -X POST ${q(u.finish)}`,
        max_mb: (kind === 'web' ? config.maxObject : U.EXT[kind] ? config.maxUpload : config.maxImage) / 1e6, valid_for: '1 hour, one use', next: 'Replace PATH/TO with the real folder and run the whole command: the first part sends the file, the second has it checked. When it answers ok, call publish_game if the game is still a draft.' };
    }
    case 'publish_game': { const g = await mine(); await publish(g, c.user); return await report(g.id); }
    case 'unpublish_game': { const g = await mine(); await hide(g.id); return await report(g.id); }
  }
}
async function mcp(req, res, url) {
  // Browsers send Origin; AI tools do not. This stops other websites from reaching a local copy.
  if (req.headers.origin && req.headers.origin !== config.origin) throw new UserError('That request did not come from this site.', 403);
  const c = { req, res, url };
  if (!(await A.allow(`mcp|${A.ipOf(req)}`, 600, 10))) throw new UserError('Too many requests. Wait a few minutes.', 429);
  c.user = await A.keyUser(req);
  if (!c.user) { res.setHeader('WWW-Authenticate', 'Bearer'); throw new UserError(`Add your key as "Authorization: Bearer box_...". Create one at ${config.origin}/connect`, 401); }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new UserError('Use POST.', 405); }
  let msg; const raw = await readBody(req, 4e6, 'That is more than 4 MB. Use get_upload_link for large games.');
  try { msg = JSON.parse(raw); } catch { return json(c, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That is not valid JSON.' } }, 400); }
  const out = await answer(msg, (name, args) => runTool(c, name, args));
  if (!out) { res.writeHead(202); return res.end(); }
  json(c, out);
}
async function finishUpload(req, res, url) {
  const t = await A.takeTicket(url.pathname.slice(8));
  if (!t) throw new UserError('This upload was already finished or has run out. Start it again.', 404);
  const g = await get('SELECT g.* FROM games g JOIN users u ON u.id=g.owner_id WHERE g.id=? AND u.suspended=0', t.game_id) || missing();
  await U.finish(g, t);
  json({ res }, { ok: true, ...await report(g.id) });
}

on('GET', '/admin', async (c) => show(c, 'Review', V.admin({ pending: await all(`${CARD} WHERE g.status='pending' AND u.suspended=0 ORDER BY g.updated_at`), removed: await all(`${CARD} WHERE g.status='removed' ORDER BY g.updated_at DESC LIMIT 50`), suspended: await all('SELECT * FROM users WHERE suspended=1'),
  reports: (await all(`SELECT r.*, g.title, g.slug, g.status, g.owner_id, u.username reporter FROM reports r JOIN games g ON g.id=r.game_id JOIN users u ON u.id=r.user_id WHERE r.open=1 ORDER BY r.id`)) })), admins);
on('POST', '/admin/games/:id/approve', async (c) => {
  const g = (await get(`SELECT * FROM games WHERE id=? AND status IN ('pending','removed')`, c.p.id)) || missing();
  await run(`UPDATE games SET status='live', mod_note='', published_at=COALESCE(published_at,?) WHERE id=?`, Date.now(), g.id);
  await run('UPDATE users SET trusted=1 WHERE id=?', g.owner_id); go(c, '/admin?ok=approved');
}, admins);
on('POST', '/admin/games/:id/remove', async (c) => {
  const f = await readForm(c.req), g = (await get('SELECT * FROM games WHERE id=?', c.p.id)) || missing();
  await run(`UPDATE games SET status='removed', mod_note=?, updated_at=? WHERE id=?`, text(f.note, 300), Date.now(), g.id);
  await run('UPDATE users SET trusted=0 WHERE id=?', g.owner_id); await run('UPDATE reports SET open=0 WHERE game_id=?', g.id); go(c, '/admin?ok=taken');
}, admins);
on('POST', '/admin/reports/:id/close', async (c) => { await run('UPDATE reports SET open=0 WHERE id=?', c.p.id); go(c, '/admin?ok=dismissed'); }, admins);
on('POST', '/admin/users/:id/suspend', async (c) => {
  if (!(await run('UPDATE users SET suspended=1, trusted=0 WHERE id=? AND is_admin=0', c.p.id)).changes) throw new UserError('Admins cannot be suspended here.', 403);
  await run('DELETE FROM sessions WHERE user_id=?', c.p.id); go(c, '/admin?ok=suspended');
}, admins);
on('POST', '/admin/users/:id/restore', async (c) => { await run('UPDATE users SET suspended=0 WHERE id=?', c.p.id); go(c, '/admin?ok=restored'); }, admins);
on('GET', '/rules', async (c) => show(c, 'Upload rules', V.rules()));

const HEAD = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ${config.supabaseUrl}; form-action 'self'; frame-src ${config.gamesOrigin}; base-uri 'none'; frame-ancestors 'none'`,
  ...(config.secure && { 'Strict-Transport-Security': 'max-age=31536000' }) };

const packed = new Map();
/** Scripts and styles, compressed once and kept until the file changes. */
async function sendPacked(req, res, file, type) {
  const st = await fsp.stat(file).catch(() => missing()), tag = `"${st.mtimeMs}-${st.size}"`;
  let p = packed.get(file);
  if (p?.tag !== tag) packed.set(file, p = { tag, data: await gzip(await fsp.readFile(file)) });
  const h = { 'Content-Type': type, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache', ETag: tag };
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, h); return res.end(); }
  res.writeHead(200, { ...h, 'Content-Length': p.data.length }); res.end(req.method === 'HEAD' ? undefined : p.data);
}

async function site(req, res, url) {
  for (const [k, v] of Object.entries(HEAD)) res.setHeader(k, v);
  const get_ = req.method === 'GET' || req.method === 'HEAD';
  if (get_ && url.pathname.startsWith('/static/')) {
    const f = decodeURIComponent(url.pathname.slice(8));
    const file = inside(path.join(ROOT, 'public/static'), f);
    if (/\.(js|css)$/.test(f) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) return sendPacked(req, res, file, TYPES[extOf(f)]);
    const data = await fsp.readFile(file).catch(() => missing());
    res.writeHead(200, { 'Content-Type': TYPES[extOf(f)] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': f.startsWith('fonts/') ? 'public, max-age=31536000' : 'no-cache' });
    return res.end(req.method === 'HEAD' ? undefined : data);
  }
  if (get_ && url.pathname.startsWith('/media/')) {
    const f = url.pathname.slice(7);
    if (!/^[0-9a-f]{32}\.(png|jpg|webp|gif)$/.test(f)) missing();
    return sendObject(req, res, `media/${f}`, { 'Content-Type': TYPES[extOf(f)], 'Cache-Control': 'public, max-age=31536000, immutable', 'Vercel-CDN-Cache-Control': 'max-age=31536000' });
  }
  if (url.pathname === '/mcp') return mcp(req, res, url);
  if (req.method === 'PUT' && url.pathname.startsWith('/inbox/')) {
    const r = await receiveLocal(req, url.pathname.slice(7), url.searchParams.get('s'));
    if (r === 413) throw new UserError('That file is too large.', 413);
    if (!r) missing();
    return json({ res }, {});
  }
  if (url.pathname.startsWith('/upload/') && req.method === 'POST') return finishUpload(req, res, url);
  const c = { req, res, url, user: (await A.currentUser(req)) };
  // Other websites cannot make a visitor's browser post here.
  if (!get_ && req.headers.origin !== config.origin) throw new UserError('That request did not come from this site.', 403);
  for (const r of routes) {
    if (r.method !== (get_ ? 'GET' : req.method)) continue;
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    c.p = m.groups || {};
    if (r.auth && !c.user) {
      if (url.pathname.startsWith('/api/')) throw new UserError('Sign in first.', 401);
      return go(c, '/login?next=' + encodeURIComponent(get_ ? url.pathname + url.search : '/'));
    }
    if (r.admin && !c.user.is_admin) missing();
    return r.fn(c);
  }
  missing();
}

/** Hanging up while a browser is still sending would hide the reason, so take in the rest first, within limits. */
const drain = (req) => new Promise((done) => {
  let left = 100e6;
  const timer = setTimeout(done, 20_000);
  const end = () => { clearTimeout(timer); done(); };
  req.on('data', (d) => { if ((left -= d.length) < 0) end(); }).on('end', end).on('close', end).on('error', end).resume();
});

/** The first start of a new site makes the storage and adds the sample games. */
let ready;
const boot = () => ready ||= (async () => {
  if (await get("SELECT 1 FROM secrets WHERE name='setup'")) { if (!config.samples) await removeSamples(); return; }
  await storage.setup();
  if (config.samples) await addSamples().catch(async (e) => { await removeSamples().catch(() => {}); throw e; });
  await run("INSERT INTO secrets VALUES ('setup','1') ON CONFLICT DO NOTHING");
})().catch((e) => { ready = null; throw e; });

export async function handle(req, res) {
  let api = false, url;
  try {
    const host = String(req.headers.host || '').toLowerCase();
    try { url = new URL(req.url, 'http://x'); decodeURIComponent(url.pathname); } catch { throw new UserError('Bad address', 400); }
    api = /^\/(api\/|upload\/|inbox\/|mcp$)/.test(url.pathname);
    await boot();
    if (host === config.gamesHost) { api = 'game'; await serveGame(req, res, url); }
    else if (host === config.siteHost) await site(req, res, url);
    else throw new UserError('Unknown address', 421);
  } catch (e) {
    const known = e instanceof UserError;
    if (!known && e.code !== 'ERR_STREAM_PREMATURE_CLOSE' && e.code !== 'ECONNRESET') console.error(new Date().toISOString(), req.method, url?.pathname, e);
    if (res.headersSent || res.destroyed) return res.destroy();
    const code = known ? e.status : 500, text_ = known ? e.message : 'Something went wrong on our side. Try again in a minute.';
    if (!req.complete && !req.destroyed) { res.setHeader('Connection', 'close'); await drain(req); if (res.destroyed) return; }
    if (api === 'game' || !url || code === 421) { res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...(api === 'game' && { 'Access-Control-Allow-Origin': '*' }) }); return res.end(text_); }
    if (api) { res.writeHead(code, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: text_ })); }
    res.writeHead(code, { 'Content-Type': TYPES.html });
    res.end(V.page({ title: code === 404 ? 'Page not found' : 'Problem', user: await A.currentUser(req).catch(() => null), body: V.message({ title: code === 404 ? 'Nothing in this box' : 'That did not work', text: text_ }) }));
  }
}

export const server = http.createServer(handle);
if (!config.hosted) { // on Vercel, api/index.mjs hands requests over instead
  server.requestTimeout = 60 * 60 * 1000; // large uploads on slow lines
  server.headersTimeout = 20_000;
  server.listen(config.port, config.bind, () => console.log(`${config.name} is running at ${config.origin}`));
  // Closes the database properly when the site is stopped.
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, async () => { server.close(); server.closeAllConnections(); await close().catch(() => {}); process.exit(0); });
}
