/* The same site as it runs on the web: a real Postgres connection, and a stand-in that answers like Supabase does. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const KEY = 'sb_secret_test', objects = new Map(), logins = new Map(), seen = []; let buckets = 0;
const fake = http.createServer(async (req, res) => {
  const parts = []; for await (const p of req) parts.push(p);
  const body = Buffer.concat(parts), url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname);
  const say = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  const json = () => JSON.parse(body);
  let m;
  if (req.method === 'PUT' && (m = /^\/storage\/v1\/object\/upload\/sign\/eternal\/(.+)$/.exec(path))) { if (url.searchParams.get('token') !== 'T') return say(400, {}); objects.set(m[1], body); return say(200, {}); }
  if ((m = /^\/storage\/v1\/object\/sign\/eternal\/(.+)$/.exec(path)) && req.method === 'GET') { res.writeHead(200); return res.end(objects.get(m[1])); }
  if (req.headers.apikey !== KEY || req.headers.authorization) return say(401, { message: 'a new secret key goes in the apikey header only' });
  seen.push(`${req.method} ${path}`);
  if (path === '/storage/v1/bucket') { assert.equal(json().public, false); return buckets++ ? say(409, {}) : say(200, {}); }
  if (m) return say(200, { signedURL: `/object/sign/eternal/${m[1]}?token=T` });
  if ((m = /^\/storage\/v1\/object\/upload\/sign\/eternal\/(.+)$/.exec(path))) return say(200, { url: `/object/upload/sign/eternal/${m[1]}?token=T` });
  if (path === '/storage/v1/object/move') { const { sourceKey: a, destinationKey: b } = json(); objects.set(b, objects.get(a)); objects.delete(a); return say(200, {}); }
  if (req.method === 'DELETE' && path === '/storage/v1/object/eternal') { for (const k of json().prefixes) objects.delete(k); return say(200, []); }
  if ((m = /^\/storage\/v1\/object\/authenticated\/eternal\/(.+)$/.exec(path))) { const o = objects.get(m[1]); if (!o) return say(400, { error: 'not_found' }); res.writeHead(200, { 'Content-Length': o.length }); return res.end(o); }
  if (req.method === 'POST' && (m = /^\/storage\/v1\/object\/eternal\/(.+)$/.exec(path))) { objects.set(m[1], body); return say(200, {}); }
  if (path === '/auth/v1/admin/users') { const { email, password } = json(); if (logins.has(email)) return say(422, { error_code: 'email_exists' }); if (password.startsWith('password')) return say(422, { error_code: 'weak_password' }); const id = crypto.randomUUID(); logins.set(email, { id, password }); return say(200, { id, email }); }
  if ((m = /^\/auth\/v1\/admin\/users\/(.+)$/.exec(path))) { const [email, u] = [...logins].find(([, x]) => x.id === m[1]); if (req.method === 'DELETE') logins.delete(email); else u.password = json().password; return say(200, {}); }
  if (path === '/auth/v1/token') { const { email, password } = json(), u = logins.get(email); assert.ok(req.headers['sb-forwarded-for']); return u?.password === password ? say(200, { user: { id: u.id } }) : say(400, { error_code: 'invalid_credentials' }); }
  say(404, {});
});
const PORT = 5241, ORIGIN = 'https://eternal.test', GAMES = 'eternal-play.test';
const lite = await PGlite.create(), pgs = new PGLiteSocketServer({ db: lite, port: 5242, host: '127.0.0.1', maxConnections: 10 });
await pgs.start(); await new Promise((r) => fake.listen(5243, '127.0.0.1', r));
Object.assign(process.env, { VERCEL: '1', DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5242/postgres', SUPABASE_URL: 'http://127.0.0.1:5243', SUPABASE_SECRET_KEY: KEY, SITE_ORIGIN: ORIGIN, GAMES_ORIGIN: `https://${GAMES}` });
const { default: handle } = await import('../api/index.mjs'), { get, close } = await import('../lib/db.mjs');
const web = http.createServer(handle);
before(() => new Promise((r) => web.listen(PORT, r)));
after(async () => { web.close(); web.closeAllConnections(); await close(); fake.close(); fake.closeAllConnections(); await pgs.stop(); await lite.close(); });
const call = (method, path, { cookie, form, host = 'eternal.test' } = {}) => new Promise((ok, no) => {
  const data = form && new URLSearchParams(form).toString();
  const r = http.request({ port: PORT, host: '127.0.0.1', method, path, headers: { host, origin: ORIGIN, 'x-forwarded-for': '203.0.113.9', ...(cookie && { cookie }), ...(data && { 'content-length': Buffer.byteLength(data) }) } }, (m) => { const p = []; m.on('data', (d) => p.push(d)); m.on('end', () => ok({ code: m.statusCode, h: m.headers, text: Buffer.concat(p).toString() })); });
  r.on('error', no); r.end(data);
});

test('on the web: Supabase holds the logins, the data and the files', async () => {
  const home = await call('GET', '/'); assert.equal(home.code, 200, home.text); assert.ok(home.text.includes('Kite Cut'), 'a new site starts with the sample games');
  const cover = /\/media\/[0-9a-f]+\.png/.exec(home.text)[0]; assert.equal((await call('GET', cover)).code, 200);
  assert.match(home.h['content-security-policy'], /connect-src 'self' http:\/\/127\.0\.0\.1:5243;.*frame-src https:\/\/eternal-play\.test;/);
  const join = (username, password = 'a long test phrase') => call('POST', '/signup', { form: { username, email: `${username}@test.dev`, password } });
  assert.match((await join('weak', 'password123')).text, /too easy to guess/);
  const r = await join('maker'); assert.equal(r.code, 303, r.text);
  assert.match(r.h['set-cookie'][0], /^__Host-session=.*; Secure/); const cookie = r.h['set-cookie'][0].split(';')[0];
  const row = await get("SELECT * FROM users WHERE username='maker'"); assert.equal(row.password, null, 'no password here'); assert.equal(row.auth_id, logins.get('maker@test.dev').id);
  const login = (password) => call('POST', '/login', { form: { username: 'MAKER', password } });
  assert.equal((await login('wrong')).code, 400); assert.equal((await login('a long test phrase')).code, 303);
  assert.equal((await call('POST', '/login', { form: { username: 'samples', password: '' } })).code, 400);
  assert.equal((await call('POST', '/settings/password', { cookie, form: { old: 'a long test phrase', password: 'another long phrase' } })).code, 303);
  assert.equal((await login('a long test phrase')).code, 400);
  const again = await login('another long phrase'), c2 = again.h['set-cookie'][0].split(';')[0];
  const id = Number(/dashboard\/(\d+)/.exec((await call('POST', '/dashboard/new', { cookie: c2, form: { title: 'Cloud game' } })).h.location)[1]);
  const before_ = objects.size;
  const send = async (kind, name, body) => { const a = JSON.parse((await call('POST', `/api/games/${id}/uploads/${kind}?name=${name}`, { cookie: c2 })).text); assert.ok(a.puts[0].startsWith('http://127.0.0.1:5243/storage/v1/')); assert.equal((await fetch(a.puts[0], { method: 'PUT', body })).status, 200); return call('POST', a.finish.replace(ORIGIN, '')); };
  assert.equal((await send('web', 'g.html', '<h1>cloud</h1>')).code, 200); assert.equal((await send('windows', 'g.zip', 'zipzip')).code, 200);
  assert.equal(objects.size, before_ + 2, 'the inbox is empty again');
  const g = await get("SELECT g.share_key k, f.token t FROM games g JOIN files f ON f.game_id=g.id AND f.kind='web' WHERE g.id=?", id);
  assert.match((await call('GET', `/g${id}-${g.k}/${g.t.slice(0, 8)}/`, { host: GAMES })).text, /<h1>cloud<\/h1>$/);
  const down = await call('GET', `/download/${(await get("SELECT id FROM files WHERE kind='windows'")).id}`, { cookie: c2 });
  assert.equal(down.code, 303); assert.match(down.h.location, /download=g\.zip$/); assert.equal(await (await fetch(down.h.location)).text(), 'zipzip');
  await call('POST', `/dashboard/${id}/delete`, { cookie: c2, form: {} }); assert.equal(objects.size, before_);
  assert.equal(seen.filter((s) => s.endsWith('/bucket')).length, 1);
  assert.equal((await get("SELECT COUNT(*) n FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity")).n, 0, 'no table is open to the public API');
});
