import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { config, ROOT } from './lib/config.mjs';
import { get, all, run } from './lib/db.mjs';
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

async function sendFile(req, res, file, headers = {}) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile()) throw new UserError('Not found', 404);
  const h = { 'Accept-Ranges': 'bytes', 'Last-Modified': st.mtime.toUTCString(), ...headers };
  let start = 0, end = st.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2]) && st.size) {
    start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206; h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  h['Content-Length'] = st.size ? end - start + 1 : 0;
  res.writeHead(code, h);
  if (req.method === 'HEAD' || !st.size) return res.end();
  await pipeline(fs.createReadStream(file, { start, end }), res).catch(() => {}); // the visitor left
}
function inside(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new UserError('Not found', 404);
  return p;
}

/* ---------- Uploaded games: own host per game, no cookies, no access to the site ---------- */
async function serveGame(req, res, id, key, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new UserError('Not allowed', 405);
  const f = get(`SELECT f.token, f.isolate OR g.threads isolate FROM games g JOIN files f ON f.game_id=g.id AND f.kind='web' JOIN users u ON u.id=g.owner_id
    WHERE g.id=? AND g.share_key=? AND g.status<>'removed' AND u.suspended=0`, id, key);
  // A game may not install a service worker: it could go on running after the game is taken down.
  if (!f || req.headers['service-worker']) throw new UserError('Not found', 404);
  const base = U.dir('builds', f.token);
  let rel = decodeURIComponent(url.pathname).slice(1);
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  // The game sits at the top of its own address, so "/assets/x.js" from React or Vite just works.
  const h = { 'Cache-Control': 'private, no-cache', ETag: `"${f.token}"`, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `frame-ancestors ${config.origin}`, 'Cross-Origin-Resource-Policy': 'cross-origin', ...(f.isolate && ISOLATE) };
  const isFile = (r) => fsp.stat(inside(base, r)).then((s) => s.isFile(), () => false);
  let file = rel;
  if (!(await isFile(rel))) {
    if (await isFile(rel + '.gz')) file = rel + '.gz'; // only the compressed copy was uploaded
    else if (await isFile(rel + '.br')) file = rel + '.br';
    else if (!extOf(rel) && /text\/html/.test(req.headers.accept || '')) file = rel = 'index.html'; // a page address made by a router
    else throw new UserError('Not found', 404);
  }
  if (req.headers['if-none-match'] === h.ETag) { res.writeHead(304, h); return res.end(); }
  // Engines ship files that are already compressed: Unity as x.wasm.gz, Unreal 4 as x.wasmgz.
  let name = file;
  const packed = /^(.+)\.(gz|br)$/i.exec(file) || /^(.+\.(?:wasm|js|data|mem|symbols))(gz)$/i.exec(file);
  if (packed) { name = packed[1]; h['Content-Encoding'] = packed[2].toLowerCase() === 'br' ? 'br' : 'gzip'; delete req.headers.range; }
  h['Content-Type'] = TYPES[extOf(name)] || 'application/octet-stream';
  await sendFile(req, res, inside(base, file), h);
}
// Lets a game use threads. Both the game and the page around it have to send this.
const ISOLATE = { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Opener-Policy': 'same-origin' };
const needsThreads = (g) => g.threads || get(`SELECT isolate i FROM files WHERE game_id=? AND kind='web'`, g.id)?.i;

/* ---------- Site ---------- */
const CARD = `SELECT g.*, u.username, u.display_name,
  (SELECT AVG(stars) FROM ratings r WHERE r.game_id=g.id) avg, (SELECT COUNT(*) FROM ratings r WHERE r.game_id=g.id) votes,
  EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') web, (SELECT GROUP_CONCAT(kind) FROM files f WHERE f.game_id=g.id) kinds
  FROM games g JOIN users u ON u.id=g.owner_id`;
const LIVE = `g.status='live' AND u.suspended=0`;
// A few votes should not beat many: pull small samples toward 3 stars.
const RATED = `(SELECT (SUM(stars)+9.0)/(COUNT(*)+3) FROM ratings r WHERE r.game_id=g.id)`;
const HOT = `(SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND h.kind IN ('play','download') AND h.day > ?)`;
const weekAgo = () => Math.floor(Date.now() / 864e5) - 7;
const PER = 24;

const routes = [];
const on = (method, pattern, fn, opt = {}) => routes.push({ method, fn, ...opt,
  re: new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => n === 'id' || n === 'sub' ? `(?<${n}>\\d+)` : `(?<${n}>[\\w.-]+)`) + '$') });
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
const slow = (c, what, max, min) => { if (!A.allow(`${what}|${c.user?.id || A.ipOf(c.req)}`, max, min)) throw new UserError('Too many tries. Wait a few minutes and try again.', 429); };

async function readBody(req, max, message) {
  if (Number(req.headers['content-length'] || 0) > max) throw new UserError(message, 413);
  const parts = []; let n = 0;
  for await (const p of req) { if ((n += p.length) > max) throw new UserError(message, 413); parts.push(p); }
  return Buffer.concat(parts).toString('utf8');
}
const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readBody(req, 100_000, 'That is too much text.')));

on('GET', '/', (c) => {
  const games = all(`${CARD} WHERE ${LIVE} ORDER BY ${HOT} DESC, g.published_at DESC LIMIT 60`, weekAgo());
  const total = get(`SELECT COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE}`).n;
  const genres = all(`SELECT g.genre, COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY g.genre ORDER BY n DESC, g.genre`);
  show(c, '', V.home({ games, total, genres }), { wide: true });
});
on('GET', '/random', (c) => {
  const g = get(`SELECT g.slug FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} ORDER BY EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') DESC, random() LIMIT 1`);
  go(c, g ? `/g/${g.slug}` : '/');
});
on('GET', '/upload', (c) => show(c, 'Upload your game', c.user ? E.newGame({ v: { engine: c.url.searchParams.get('engine') } }) : V.upload()));
on('GET', '/games', (c) => {
  const p = c.url.searchParams;
  const f = { q: text(p.get('q'), 80), genre: V.GENRES[p.get('genre')] ? p.get('genre') : '', on: V.KINDS[p.get('on')] ? p.get('on') : '', made: ENGINES[p.get('made')] ? p.get('made') : '',
    tag: text(p.get('tag'), 24).toLowerCase(), sort: ['new', 'rated'].includes(p.get('sort')) ? p.get('sort') : '', page: Math.max(1, Math.min(9999, parseInt(p.get('page')) || 1)) };
  const where = [LIVE], a = [];
  for (const w of f.q.split(/\s+/).filter(Boolean).slice(0, 6)) {
    const like = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(g.title LIKE ? ESCAPE '\\' OR g.tagline LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM tags t WHERE t.game_id=g.id AND t.tag LIKE ? ESCAPE '\\'))`);
    a.push(like, like, like, like, like);
  }
  if (f.genre) { where.push('g.genre=?'); a.push(f.genre); }
  if (f.made) { where.push('g.engine=?'); a.push(f.made); }
  if (f.on) { where.push('EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind=?)'); a.push(f.on); }
  if (f.tag) { where.push('EXISTS(SELECT 1 FROM tags t WHERE t.game_id=g.id AND t.tag=?)'); a.push(f.tag); }
  const w = where.join(' AND ');
  const total = get(`SELECT COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${w}`, ...a).n;
  const pages = Math.max(1, Math.ceil(total / PER)); f.page = Math.min(f.page, pages);
  const order = { new: 'g.published_at DESC', rated: `${RATED} DESC, g.published_at DESC`, '': `${HOT} DESC, g.published_at DESC` }[f.sort];
  const games = all(`${CARD} WHERE ${w} ORDER BY ${order} LIMIT ${PER} OFFSET ?`, ...a, ...(f.sort ? [] : [weekAgo()]), (f.page - 1) * PER);
  const tags = all(`SELECT t.tag, COUNT(*) n FROM tags t JOIN games g ON g.id=t.game_id JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT 24`);
  const genres = all(`SELECT g.genre, COUNT(*) n FROM games g JOIN users u ON u.id=g.owner_id WHERE ${LIVE} GROUP BY g.genre ORDER BY n DESC, g.genre`);
  show(c, f.q ? `Search: ${f.q}` : 'Games', V.browse({ games, total, f, pages, tags, genres }), { q: f.q });
});

const findGame = (c, slug) => {
  const g = get(`${CARD} WHERE g.slug=?`, slug);
  const staff = g && c.user && (c.user.id === g.owner_id || c.user.is_admin);
  if (!g || (!staff && (g.status !== 'live' || get('SELECT suspended s FROM users WHERE id=?', g.owner_id).s))) missing();
  return g;
};
const showGame = (c, g, extra = {}) => {
  if (needsThreads(g)) c.res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const uid = c.user?.id || 0;
  show(c, g.title, V.game({ g, user: c.user, files: all('SELECT * FROM files WHERE game_id=? ORDER BY kind', g.id), shots: all('SELECT * FROM shots WHERE game_id=?', g.id),
    tags: all('SELECT tag FROM tags WHERE game_id=?', g.id),
    comments: all(`SELECT c.*, u.username, u.display_name FROM comments c JOIN users u ON u.id=c.user_id WHERE c.game_id=? AND u.suspended=0 ORDER BY c.id DESC LIMIT 200`, g.id),
    mine: get('SELECT stars FROM ratings WHERE game_id=? AND user_id=?', g.id, uid)?.stars, follows: !!get('SELECT 1 FROM follows WHERE user_id=? AND creator_id=?', uid, g.owner_id),
    plays: get(`SELECT COUNT(*) n FROM hits WHERE game_id=? AND kind='play'`, g.id).n,
others: all(`${CARD} WHERE ${LIVE} AND g.id<>? ORDER BY g.genre=? DESC, ${HOT} DESC, g.published_at DESC LIMIT 22`, g.id, g.genre, weekAgo()), ...extra }), { code: extra.error ? 400 : 200 });
};
on('GET', '/g/:slug', (c) => { const g = findGame(c, c.p.slug); if (g.status === 'live' && c.user?.id !== g.owner_id) A.hit(c.req, g.id, 'view'); showGame(c, g); });
// The direct link. While a game waits for its first review it opens only with the secret part of the link.
on('GET', '/play/:slug', (c) => {
  const g = get(`${CARD} WHERE g.slug=? AND u.suspended=0`, c.p.slug);
  const f = g && get(`SELECT * FROM files WHERE game_id=? AND kind='web'`, g.id);
  if (!f || !(g.status === 'live' || (g.status === 'pending' && c.url.searchParams.get('k') === g.share_key))) missing();
  c.res.writeHead(200, { 'Content-Type': TYPES.html, 'Cache-Control': 'no-store', ...(needsThreads(g) && ISOLATE), ...(g.status !== 'live' && { 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'same-origin' }) });
  c.res.end(V.playPage({ g, f }));
});
on('POST', '/g/:slug/comment', async (c) => {
  const g = findGame(c, c.p.slug), body = text((await readForm(c.req)).body, 2000);
  if (!body) return showGame(c, g, { error: 'Write something first.' });
  if (!A.allow(`comment|${c.user.id}`, 8, 5)) return showGame(c, g, { error: 'You are posting very fast. Wait a few minutes.', draft: body });
  run('INSERT INTO comments (game_id,user_id,body,created_at) VALUES (?,?,?,?)', g.id, c.user.id, body, Date.now());
  go(c, `/g/${g.slug}?ok=commented#comments`);
}, signedIn);
on('POST', '/comments/:id/delete', (c) => {
  const m = get('SELECT c.*, g.slug, g.owner_id FROM comments c JOIN games g ON g.id=c.game_id WHERE c.id=?', c.p.id) || missing();
  if (![m.user_id, m.owner_id].includes(c.user.id) && !c.user.is_admin) missing();
  run('DELETE FROM comments WHERE id=?', m.id); go(c, `/g/${m.slug}?ok=uncommented#comments`);
}, signedIn);
on('POST', '/g/:slug/rate', async (c) => {
  const g = findGame(c, c.p.slug), n = Number((await readForm(c.req)).stars);
  if (g.owner_id === c.user.id) throw new UserError('You cannot rate your own game.', 403);
  if (![1, 2, 3, 4, 5].includes(n)) throw new UserError('Choose 1 to 5 stars.');
  run('INSERT INTO ratings VALUES (?,?,?) ON CONFLICT DO UPDATE SET stars=excluded.stars', g.id, c.user.id, n);
  go(c, `/g/${g.slug}?ok=rated`);
}, signedIn);
on('POST', '/g/:slug/report', async (c) => {
  const g = findGame(c, c.p.slug), f = await readForm(c.req);
  slow(c, 'report', 10, 60);
  if (!get('SELECT 1 FROM reports WHERE game_id=? AND user_id=? AND open=1', g.id, c.user.id))
    run('INSERT INTO reports (game_id,user_id,reason,detail,created_at) VALUES (?,?,?,?,?)', g.id, c.user.id, text(f.reason, 80) || 'No reason given', text(f.detail, 1000), Date.now());
  go(c, `/g/${g.slug}?ok=reported`);
}, signedIn);
on('POST', '/api/games/:id/play', (c) => { const g = get(`SELECT owner_id FROM games WHERE id=? AND status='live'`, c.p.id); if (g && g.owner_id !== c.user?.id) A.hit(c.req, Number(c.p.id), 'play'); json(c, {}); });
on('GET', '/download/:id', async (c) => {
  const f = get(`SELECT f.*, g.slug FROM files f JOIN games g ON g.id=f.game_id WHERE f.id=? AND f.kind<>'web'`, c.p.id) || missing();
  const g = findGame(c, f.slug);
  if (g.status === 'live' && c.user?.id !== g.owner_id) A.hit(c.req, g.id, 'download');
  await sendFile(c.req, c.res, U.dir('files', f.token), { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'private, no-cache' });
});

const findUser = (name) => get('SELECT * FROM users WHERE username=? AND suspended=0', name) || missing();
on('GET', '/u/:name', (c) => {
  const who = findUser(c.p.name);
  show(c, who.display_name, V.profile({ who, user: c.user, games: all(`${CARD} WHERE ${LIVE} AND g.owner_id=? ORDER BY g.published_at DESC`, who.id),
    followers: get('SELECT COUNT(*) n FROM follows WHERE creator_id=?', who.id).n, follows: !!get('SELECT 1 FROM follows WHERE user_id=? AND creator_id=?', c.user?.id || 0, who.id) }));
});
on('POST', '/u/:name/follow', async (c) => {
  const who = findUser(c.p.name), back = (await readForm(c.req)).back;
  if (who.id !== c.user.id && !run('DELETE FROM follows WHERE user_id=? AND creator_id=?', c.user.id, who.id).changes) run('INSERT INTO follows VALUES (?,?)', c.user.id, who.id);
  go(c, back ? safeNext(back) : `/u/${who.username}`);
}, signedIn);
on('GET', '/following', (c) => show(c, 'Following', V.following({ count: get('SELECT COUNT(*) n FROM follows WHERE user_id=?', c.user.id).n,
  games: all(`${CARD} JOIN follows fo ON fo.creator_id=g.owner_id AND fo.user_id=? WHERE ${LIVE} ORDER BY g.published_at DESC LIMIT 48`, c.user.id) })), signedIn);

on('GET', '/signup', (c) => c.user ? go(c, '/') : show(c, 'Sign up', V.signup({ next: c.url.searchParams.get('next') || '' })));
on('POST', '/signup', async (c) => {
  const f = await readForm(c.req), v = { username: text(f.username, 40), email: text(f.email, 201).toLowerCase() };
  const fail = (error) => show(c, 'Sign up', V.signup({ v, error, next: f.next }), { code: 400 });
  if (!/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/i.test(v.username)) return fail('Usernames are 3 to 24 letters, numbers or hyphens.');
  if (/^(admin|administrator|support|staff|moderator|help|official|system|root)$/i.test(v.username)) return fail('That username is reserved. Choose another.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) || v.email.length > 200) return fail('That email address does not look right.');
  if ((f.password || '').length < 10 || f.password.length > 200) return fail('Use a password with at least 10 characters.');
  if (f.password.toLowerCase().includes(v.username.toLowerCase())) return fail('Your password should not contain your username.');
  slow(c, 'signup', 10, 60);
  const hash = await A.hashPassword(f.password);
  if (get('SELECT 1 FROM users WHERE username=?', v.username)) return fail('That username is taken. Choose another.');
  if (get('SELECT 1 FROM users WHERE email=?', v.email)) return fail('That email already has an account. Sign in instead.');
  const id = run('INSERT INTO users (username,email,password,display_name,created_at) VALUES (?,?,?,?,?)', v.username, v.email, hash, v.username, Date.now()).lastInsertRowid;
  go(c, safeNext(f.next), A.startSession(id));
});
on('GET', '/login', (c) => c.user ? go(c, '/') : show(c, 'Sign in', V.login({ next: c.url.searchParams.get('next') || '' })));
on('POST', '/login', async (c) => {
  const f = await readForm(c.req), name = text(f.username, 200);
  const fail = (error, code) => show(c, 'Sign in', V.login({ v: { username: name }, error, next: f.next }), { code });
  if (!A.allow(`login|${A.ipOf(c.req)}`, 30, 15) || !A.allow(`login|${name.toLowerCase()}`, 10, 15)) return fail('Too many tries. Wait 15 minutes and try again.', 429);
  const u = get('SELECT * FROM users WHERE username=? OR email=?', name, name);
  if (!(await A.checkPassword(String(f.password || '').slice(0, 200), u?.password))) return fail('That username or password is not right.', 400);
  if (u.suspended) return fail('This account is suspended.', 403);
  go(c, safeNext(f.next), A.startSession(u.id));
});
on('POST', '/logout', (c) => go(c, '/', A.endSession(c.req)));
on('GET', '/settings', (c) => show(c, 'Settings', V.settings({ user: c.user })), signedIn);
on('POST', '/settings', async (c) => {
  const f = await readForm(c.req), name = text(f.display_name, 40).replace(/\n/g, ' ');
  if (!name) return show(c, 'Settings', V.settings({ user: c.user, error: 'Your name cannot be empty.' }), { code: 400 });
  run('UPDATE users SET display_name=?, bio=? WHERE id=?', name, text(f.bio, 600), c.user.id); go(c, '/settings?ok=saved');
}, signedIn);
on('POST', '/settings/password', async (c) => {
  const f = await readForm(c.req), fail = (error) => show(c, 'Settings', V.settings({ user: c.user, error }), { code: 400 });
  slow(c, 'password', 10, 15);
  if (!(await A.checkPassword(String(f.old || '').slice(0, 200), c.user.password))) return fail('Your current password is not right.');
  if ((f.password || '').length < 10 || f.password.length > 200) return fail('Use a new password with at least 10 characters.');
  run('UPDATE users SET password=? WHERE id=?', await A.hashPassword(f.password), c.user.id);
  run('DELETE FROM sessions WHERE user_id=?', c.user.id); run('DELETE FROM api_keys WHERE user_id=?', c.user.id);
  go(c, '/settings?ok=password', A.startSession(c.user.id));
}, signedIn);

on('GET', '/dashboard', (c) => show(c, 'My games', E.dashboard({ used: U.usedBy(c.user.id), games: all(`SELECT g.*, EXISTS(SELECT 1 FROM files f WHERE f.game_id=g.id AND f.kind='web') web, (SELECT AVG(stars) FROM ratings r WHERE r.game_id=g.id) avg, (SELECT COUNT(*) FROM ratings r WHERE r.game_id=g.id) votes,
  (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='view') views, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='play') plays, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='download') downloads
  FROM games g WHERE owner_id=? ORDER BY updated_at DESC`, c.user.id) })), signedIn);
const own = (c) => get('SELECT * FROM games WHERE id=? AND owner_id=?', c.p.id, c.user.id) || missing();
const details = (f) => ({ title: text(f.title, 60).replace(/\n/g, ' '), tagline: text(f.tagline, 120).replace(/\n/g, ' '), description: text(f.description, 8000), controls: text(f.controls, 600),
  genre: V.GENRES[f.genre] ? f.genre : 'other', shape: V.SHAPES[f.shape] ? f.shape : 'wide', touch: f.touch ? 1 : 0, threads: f.threads ? 1 : 0, engine: ENGINES[f.engine] ? f.engine : '', colour: /^#[0-9a-f]{6}$/i.test(f.colour) ? f.colour : '#2742c9' });
const saveTags = (id, s) => { run('DELETE FROM tags WHERE game_id=?', id); for (const t of new Set(text(s, 200).toLowerCase().split(',').map((x) => x.replace(/[^\p{L}\p{M}\p{N} -]/gu, '').trim().slice(0, 24)).filter(Boolean).slice(0, 8))) run('INSERT INTO tags VALUES (?,?)', id, t); };
on('GET', '/dashboard/new', (c) => go(c, '/upload' + c.url.search));
on('POST', '/dashboard/new', async (c) => {
  const f = await readForm(c.req), d = details(f);
  if (!d.title) return show(c, 'New game', E.newGame({ v: d, error: 'Give your game a title.' }), { code: 400 });
  go(c, `/dashboard/${createGame(c, d, f.tags)}?ok=created`);
}, signedIn);
function createGame(c, d, tags) {
  slow(c, 'create', 20, 60);
  const base = d.title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';
  let slug = base; for (let i = 2; get('SELECT 1 FROM games WHERE slug=?', slug); i++) slug = `${base}-${i}`;
  const now = Date.now();
  const id = run(`INSERT INTO games (owner_id,slug,title,tagline,description,controls,genre,shape,touch,threads,engine,colour,created_at,updated_at,share_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,lower(hex(randomblob(9))))`,
    c.user.id, slug, d.title, d.tagline, d.description, d.controls, d.genre, d.shape, d.touch, d.threads, d.engine, d.colour, now, now).lastInsertRowid;
  saveTags(id, tags);
  return Number(id);
}
const edit = (c, g, extra = {}) => show(c, g.title, E.editor({ user: c.user, g, tags: all('SELECT tag FROM tags WHERE game_id=?', g.id).map((t) => t.tag).join(', '),
  files: all('SELECT * FROM files WHERE game_id=?', g.id), shots: all('SELECT * FROM shots WHERE game_id=?', g.id), ...extra }), { code: extra.error ? 400 : 200 });
on('GET', '/dashboard/:id', (c) => edit(c, own(c)), signedIn);
on('POST', '/dashboard/:id', async (c) => {
  const g = own(c), f = await readForm(c.req), d = details(f);
  if (!d.title) return edit(c, { ...g, ...d }, { tags: f.tags, error: 'Give your game a title.' });
  saveDetails(g.id, d, f.tags); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);
function saveDetails(id, d, tags) {
  run('UPDATE games SET title=?,tagline=?,description=?,controls=?,genre=?,shape=?,touch=?,threads=?,engine=?,colour=?,updated_at=? WHERE id=?', d.title, d.tagline, d.description, d.controls, d.genre, d.shape, d.touch, d.threads, d.engine, d.colour, Date.now(), id);
  saveTags(id, tags);
}
function publish(g, user) {
  if (g.status === 'removed') throw new UserError('A reviewer took this game down, so it cannot be published.', 409);
  if (g.status !== 'draft') return g.status;
  if (!get('SELECT 1 FROM files WHERE game_id=?', g.id)) throw new UserError('Add a game file first.');
  const status = user.trusted || user.is_admin ? 'live' : 'pending';
  run('UPDATE games SET status=?, mod_note=?, published_at=COALESCE(published_at,?) WHERE id=?', status, '', status === 'live' ? Date.now() : null, g.id);
  return status;
}
on('POST', '/dashboard/:id/publish', (c) => {
  const g = own(c);
  go(c, `/dashboard/${g.id}?ok=${publish(g, c.user) === 'live' ? 'published' : 'pending'}`);
}, signedIn);
// A new key also closes the game's own address, not only its page.
const hide = (id) => run(`UPDATE games SET status='draft', share_key=lower(hex(randomblob(9))) WHERE id=? AND status IN ('live','pending')`, id);
on('POST', '/dashboard/:id/hide', (c) => { const g = own(c); hide(g.id); go(c, `/dashboard/${g.id}?ok=hidden`); }, signedIn);
on('POST', '/dashboard/:id/delete', async (c) => { await U.deleteGame(own(c)); go(c, '/dashboard?ok=deleted'); }, signedIn);
const needsFile = (g) => { if (['live', 'pending'].includes(g.status) && !get('SELECT 1 FROM files WHERE game_id=?', g.id)) run(`UPDATE games SET status='draft' WHERE id=?`, g.id); };
on('POST', '/dashboard/:id/files/:sub/delete', async (c) => {
  const g = own(c), f = get('SELECT * FROM files WHERE id=? AND game_id=?', c.p.sub, g.id) || missing();
  run('DELETE FROM files WHERE id=?', f.id); needsFile(g); await U.dropBuild(f); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);
on('POST', '/dashboard/:id/shots/:sub/delete', async (c) => {
  const g = own(c), s = get('SELECT * FROM shots WHERE id=? AND game_id=?', c.p.sub, g.id) || missing();
  run('DELETE FROM shots WHERE id=?', s.id); await U.dropImage(s.file); go(c, `/dashboard/${g.id}?ok=saved`);
}, signedIn);

let uploading = 0; const busy = new Set();
const guarded = (fn) => async (c, g) => {
  slow(c, 'upload', 60, 60);
  if (busy.has(c.user.id)) throw new UserError('Another upload of yours is still running. Wait for it to finish.', 429);
  if (uploading >= 4) throw new UserError('The server is busy with other uploads. Try again in a minute.', 503);
  busy.add(c.user.id); uploading++;
  try { await fn(c, g); } finally { busy.delete(c.user.id); uploading--; }
};
const upload = (fn) => async (c) => { await guarded(fn)(c, own(c)); json(c, { ok: true }); };
const putCover = async (c, g) => { const i = await U.saveImage(c.req); run('UPDATE games SET cover=? WHERE id=?', i.name, g.id); await U.dropImage(g.cover); };
const putShot = async (c, g) => {
  if (get('SELECT COUNT(*) n FROM shots WHERE game_id=?', g.id).n >= 8) throw new UserError('You can add up to 8 pictures.');
  const i = await U.saveImage(c.req); run('INSERT INTO shots (game_id,file,size) VALUES (?,?,?)', g.id, i.name, i.size);
};
on('POST', '/api/games/:id/cover', upload(putCover), signedIn);
on('POST', '/api/games/:id/shot', upload(putShot), signedIn);
on('POST', '/api/games/:id/files/:kind', upload((c, g) => U.saveBuild(c.req, g, c.p.kind, c.url.searchParams.get('name'))), signedIn);

/* ---------- AI tools ---------- */
const connect = (c, extra = {}) => show(c, 'Connect AI tools', V.connect({ keys: all('SELECT * FROM api_keys WHERE user_id=? ORDER BY id DESC', c.user.id), ...extra }));
on('GET', '/connect', (c) => connect(c), signedIn);
on('POST', '/connect', async (c) => {
  const name = text((await readForm(c.req)).name, 40).replace(/\n/g, ' ') || 'My AI tool';
  slow(c, 'key', 10, 60);
  if (get('SELECT COUNT(*) n FROM api_keys WHERE user_id=?', c.user.id).n >= 10) throw new UserError('You can have up to 10 keys. Remove one first.');
  connect(c, { fresh: A.makeKey(c.user.id, name) });
}, signedIn);
on('POST', '/connect/:id/delete', (c) => { run('DELETE FROM api_keys WHERE id=? AND user_id=?', c.p.id, c.user.id); go(c, '/connect?ok=unkeyed'); }, signedIn);

const linksOf = (g) => {
  const web = get(`SELECT 1 FROM files WHERE game_id=? AND kind='web'`, g.id);
  return { play_link: web && ['live', 'pending'].includes(g.status) ? V.playLink(g) : null, page: g.status === 'live' ? `${config.origin}/g/${g.slug}` : null, edit: `${config.origin}/dashboard/${g.id}` };
};
const report = (id) => {
  const g = get('SELECT * FROM games WHERE id=?', id);
  return { game_id: g.id, title: g.title, status: g.status, made_with: ENGINES[g.engine] || null, ...linksOf(g), ...(g.mod_note && { reviewer_note: g.mod_note }),
    note: { live: 'Live. Anyone can play it with the link.', pending: 'The play link works now for anyone who has it. The game is listed on the site after its first review.', draft: 'Private draft. Publish it to get a play link.', removed: 'Taken down by a reviewer.' }[g.status] };
};
async function runTool(c, name, a) {
  const mine = () => get('SELECT * FROM games WHERE id=? AND owner_id=?', Number(a.game_id) || 0, c.user.id) || (() => { throw new UserError('You have no game with that id. Use list_my_games.', 404); })();
  const files = (g) => guarded(() => U.saveFiles(g, a.files))(c, g);
  const make = () => { const d = details(a); if (!d.title) throw new UserError('Give the game a title.'); return createGame(c, d, a.tags); };
  switch (name) {
    case 'list_my_games': return all(`SELECT g.id, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='play') plays, (SELECT COUNT(*) FROM hits h WHERE h.game_id=g.id AND kind='download') downloads FROM games g WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100`, c.user.id).map((g) => ({ ...report(g.id), plays: g.plays, downloads: g.downloads }));
    case 'create_game': return report(make());
    case 'deploy_game': {
      const id = make(), g = get('SELECT * FROM games WHERE id=?', id);
      try { await files(g); } catch (e) { await U.deleteGame(g); throw e; } // no empty draft left behind
      publish(g, c.user); return report(id);
    }
    case 'update_game': {
      const g = mine(), tags = a.tags ?? all('SELECT tag FROM tags WHERE game_id=?', g.id).map((t) => t.tag).join(',');
      const given = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== null && v !== undefined));
      const d = details({ ...g, ...given }); if (!d.title) throw new UserError('The title cannot be empty.');
      saveDetails(g.id, d, tags); return report(g.id);
    }
    case 'upload_files': { const g = mine(); await files(g); return report(g.id); }
    case 'get_upload_link': {
      const g = mine(), file = text(a.filename, 120).replace(/[^\w .()+-]/g, '_');
      if (!U.EXT[a.kind] && !['cover', 'picture'].includes(a.kind)) throw new UserError('Unknown kind of file.');
      if (U.EXT[a.kind] && !U.EXT[a.kind].includes(path.extname(file).toLowerCase())) throw new UserError(`For ${a.kind}, use one of these file types: ${U.EXT[a.kind].join(', ')}.`);
      slow(c, 'ticket', 60, 60);
      const url = `${config.origin}/upload/${A.makeTicket(g.id, a.kind, file)}`;
      return { upload_url: url, command: `curl --fail-with-body -T "PATH/TO/${file}" "${url}"`, max_mb: (a.kind === 'web' ? config.maxWeb : U.EXT[a.kind] ? config.maxUpload : config.maxImage) / 1e6, valid_for: '15 minutes, one use', next: 'Replace PATH/TO with the real folder. When the upload answers ok, call publish_game if the game is still a draft.' };
    }
    case 'publish_game': { const g = mine(); publish(g, c.user); return report(g.id); }
    case 'unpublish_game': { const g = mine(); hide(g.id); return report(g.id); }
  }
}
async function mcp(req, res, url) {
  // Browsers send Origin; AI tools do not. This stops other websites from reaching a local copy.
  if (req.headers.origin && req.headers.origin !== config.origin) throw new UserError('That request did not come from this site.', 403);
  const c = { req, res, url };
  if (!A.allow(`mcp|${A.ipOf(req)}`, 600, 10)) throw new UserError('Too many requests. Wait a few minutes.', 429);
  c.user = A.keyUser(req);
  if (!c.user) { res.setHeader('WWW-Authenticate', 'Bearer'); throw new UserError(`Add your key as "Authorization: Bearer box_...". Create one at ${config.origin}/connect`, 401); }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new UserError('Use POST.', 405); }
  let msg; const raw = await readBody(req, 12e6, 'That is more than 12 MB. Use get_upload_link for large games.');
  try { msg = JSON.parse(raw); } catch { return json(c, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That is not valid JSON.' } }, 400); }
  const out = await answer(msg, (name, args) => runTool(c, name, args));
  if (!out) { res.writeHead(202); return res.end(); }
  json(c, out);
}
async function ticketUpload(req, res, url) {
  const c = { req, res, url }, t = A.takeTicket(url.pathname.slice(8));
  if (!t) throw new UserError('This upload link was already used or has run out. Ask for a new one.', 404);
  const g = get('SELECT * FROM games WHERE id=?', t.game_id);
  c.user = get('SELECT * FROM users WHERE id=? AND suspended=0', g.owner_id) || missing();
  await guarded(t.kind === 'cover' ? putCover : t.kind === 'picture' ? putShot : () => U.saveBuild(req, g, t.kind, t.name))(c, g);
  json(c, { ok: true, ...report(g.id) });
}

on('GET', '/admin', (c) => show(c, 'Review', V.admin({ pending: all(`${CARD} WHERE g.status='pending' AND u.suspended=0 ORDER BY g.updated_at`), removed: all(`${CARD} WHERE g.status='removed' ORDER BY g.updated_at DESC LIMIT 50`), suspended: all('SELECT * FROM users WHERE suspended=1'),
  reports: all(`SELECT r.*, g.title, g.slug, g.status, g.owner_id, u.username reporter FROM reports r JOIN games g ON g.id=r.game_id JOIN users u ON u.id=r.user_id WHERE r.open=1 ORDER BY r.id`) })), admins);
on('POST', '/admin/games/:id/approve', (c) => {
  const g = get(`SELECT * FROM games WHERE id=? AND status IN ('pending','removed')`, c.p.id) || missing();
  run(`UPDATE games SET status='live', mod_note='', published_at=COALESCE(published_at,?) WHERE id=?`, Date.now(), g.id);
  run('UPDATE users SET trusted=1 WHERE id=?', g.owner_id); go(c, '/admin?ok=approved');
}, admins);
on('POST', '/admin/games/:id/remove', async (c) => {
  const f = await readForm(c.req), g = get('SELECT * FROM games WHERE id=?', c.p.id) || missing();
  run(`UPDATE games SET status='removed', mod_note=?, updated_at=? WHERE id=?`, text(f.note, 300), Date.now(), g.id);
  run('UPDATE users SET trusted=0 WHERE id=?', g.owner_id); run('UPDATE reports SET open=0 WHERE game_id=?', g.id); go(c, '/admin?ok=taken');
}, admins);
on('POST', '/admin/reports/:id/close', (c) => { run('UPDATE reports SET open=0 WHERE id=?', c.p.id); go(c, '/admin?ok=dismissed'); }, admins);
on('POST', '/admin/users/:id/suspend', (c) => {
  if (!run('UPDATE users SET suspended=1, trusted=0 WHERE id=? AND is_admin=0', c.p.id).changes) throw new UserError('Admins cannot be suspended here.', 403);
  run('DELETE FROM sessions WHERE user_id=?', c.p.id); go(c, '/admin?ok=suspended');
}, admins);
on('POST', '/admin/users/:id/restore', (c) => { run('UPDATE users SET suspended=0 WHERE id=?', c.p.id); go(c, '/admin?ok=restored'); }, admins);
on('GET', '/rules', (c) => show(c, 'Upload rules', V.rules()));

const HEAD = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src ${config.gamesCsp}; base-uri 'none'; frame-ancestors 'none'`,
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
    const file = inside(path.join(ROOT, 'public'), f);
    if (/\.(js|css)$/.test(f) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) return sendPacked(req, res, file, TYPES[extOf(f)]);
    return sendFile(req, res, file, { 'Content-Type': TYPES[extOf(f)] || 'application/octet-stream', 'Cache-Control': f.startsWith('fonts/') ? 'public, max-age=31536000' : 'no-cache' });
  }
  if (get_ && url.pathname.startsWith('/media/')) {
    const f = url.pathname.slice(7);
    if (!/^[0-9a-f]{32}\.(png|jpg|webp|gif)$/.test(f)) missing();
    return sendFile(req, res, U.dir('media', f), { 'Content-Type': TYPES[extOf(f)], 'Cache-Control': 'public, max-age=31536000, immutable' });
  }
  if (url.pathname === '/mcp') return mcp(req, res, url);
  if (url.pathname.startsWith('/upload/') && ['PUT', 'POST'].includes(req.method)) return ticketUpload(req, res, url);
  const c = { req, res, url, user: A.currentUser(req) };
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

export const server = http.createServer(async (req, res) => {
  let api = false, url;
  try {
    const host = String(req.headers.host || '').toLowerCase();
    try { url = new URL(req.url, 'http://x'); decodeURIComponent(url.pathname); } catch { throw new UserError('Bad address', 400); }
    api = /^\/(api\/|upload\/|mcp$)/.test(url.pathname);
    const id = host.endsWith('.' + config.gamesHost) && /^g(\d+)-([0-9a-f]{18})$/.exec(host.slice(0, -config.gamesHost.length - 1));
    if (id) { api = 'game'; await serveGame(req, res, Number(id[1]), id[2], url); }
    else if (host === config.siteHost) await site(req, res, url);
    else throw new UserError('Unknown address', 421);
  } catch (e) {
    const known = e instanceof UserError;
    if (!known && e.code !== 'ERR_STREAM_PREMATURE_CLOSE' && e.code !== 'ECONNRESET') console.error(new Date().toISOString(), req.method, url?.pathname, e);
    if (res.headersSent || res.destroyed) return res.destroy();
    const code = known ? e.status : 500, text_ = known ? e.message : 'Something went wrong on our side. Try again in a minute.';
    if (!req.complete && !req.destroyed) { res.setHeader('Connection', 'close'); await drain(req); if (res.destroyed) return; }
    if (api === 'game' || !url || code === 421) { res.writeHead(code, { 'Content-Type': 'text/plain' }); return res.end(text_); }
    if (api) { res.writeHead(code, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: text_ })); }
    res.writeHead(code, { 'Content-Type': TYPES.html });
    res.end(V.page({ title: code === 404 ? 'Page not found' : 'Problem', user: A.currentUser(req), body: V.message({ title: code === 404 ? 'Nothing in this box' : 'That did not work', text: text_ }) }));
  }
});
server.requestTimeout = 60 * 60 * 1000; // large uploads on slow lines
server.headersTimeout = 20_000;
// Anything left in tmp belongs to an upload that a restart cut off.
for (const f of fs.readdirSync(U.dir('tmp'))) fs.rmSync(U.dir('tmp', f), { force: true });
server.listen(config.port, config.bind, () => console.log(`${config.name} is running at ${config.origin}`));
