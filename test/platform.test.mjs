import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-test-'));
const PORT = 5239, ORIGIN = `http://localhost:${PORT}`;
Object.assign(process.env, { PORT, DATA_DIR: DIR, MAX_UPLOAD_MB: '2', MAX_WEB_MB: '2', MAX_UNPACKED_MB: '3', KEEP_FREE_MB: '100', TRUST_PROXY: '1' });
const { server } = await import('../server.mjs');
const { get, run } = await import('../lib/db.mjs');
before(() => server.listening || new Promise((r) => server.once('listening', r)));
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(DIR, { recursive: true }); });

function call(method, url, { cookie, form, body, origin = ORIGIN, host = `localhost:${PORT}`, headers = {} } = {}) {
  const data = form ? new URLSearchParams(form).toString() : body;
  return new Promise((res, rej) => {
    const r = http.request({ port: PORT, host: '127.0.0.1', method, path: url, headers: { host, ...(origin && method !== 'GET' && { origin }), ...(cookie && { cookie }), ...(data && { 'content-length': Buffer.byteLength(data) }), ...headers } }, (m) => {
      const p = []; m.on('data', (d) => p.push(d)); m.on('end', () => { const raw = Buffer.concat(p); res({ code: m.statusCode, h: m.headers, raw, text: raw.toString() }); });
    });
    r.on('error', rej); r.end(data);
  });
}
async function account(name) {
  const r = await call('POST', '/signup', { form: { username: name, email: `${name}@test.dev`, password: 'a long test phrase' }, headers: { 'x-forwarded-for': `test-${name}` } });
  assert.equal(r.code, 303, r.text);
  return r.h['set-cookie'][0].split(';')[0];
}
function zip(files) {
  const d = fs.mkdtempSync(path.join(DIR, 'z-'));
  for (const [n, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), c); }
  execFileSync('zip', ['-qr', 'out.zip', ...Object.keys(files)], { cwd: d });
  return fs.readFileSync(path.join(d, 'out.zip'));
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
async function draft(cookie, title) {
  const r = await call('POST', '/dashboard/new', { cookie, form: { title, tagline: 'A test', genre: 'puzzle', tags: 'One, two' } });
  return Number(/dashboard\/(\d+)/.exec(r.h.location)[1]);
}
const gameHost = (id) => `g${id}-${get('SELECT share_key k FROM games WHERE id=?', id).k}.play.localhost:${PORT}`;

test('the whole path: sign up, upload, review, play, rate, comment, take down', async () => {
  const maker = await account('maker'), player = await account('player'), boss = await account('boss');
  run("UPDATE users SET is_admin=1 WHERE username='boss'");
  const id = await draft(maker, 'Test <b>Game</b>');
  const slug = get('SELECT slug FROM games WHERE id=?', id).slug;
  assert.equal((await call('POST', `/dashboard/${id}/publish`, { cookie: maker, form: {} })).code, 400, 'needs cover and file');
  assert.equal((await call('POST', `/api/games/${id}/cover`, { cookie: maker, body: PNG })).code, 200);
  const up = await call('POST', `/api/games/${id}/files/web?name=game.zip`, { cookie: maker, body: zip({ 'inner/index.html': '<h1>hi</h1>', 'inner/a.wasm.gz': zlib.gzipSync('wasm!') }) });
  assert.equal(up.code, 200, up.text);
  assert.equal((await call('GET', `/g/${slug}`)).code, 404, 'drafts are private');
  await call('POST', `/dashboard/${id}/publish`, { cookie: maker, form: {} });
  assert.equal(get('SELECT status FROM games WHERE id=?', id).status, 'pending');
  assert.equal((await call('GET', '/admin', { cookie: maker })).code, 404);
  assert.equal((await call('POST', `/admin/games/${id}/approve`, { cookie: maker, form: {} })).code, 404);
  assert.equal((await call('POST', `/admin/games/${id}/approve`, { cookie: boss, form: {} })).code, 303);
  const pg = await call('GET', `/g/${slug}`);
  assert.equal(pg.code, 200); assert.ok(!pg.text.includes('<b>Game</b>'), 'title is escaped');
  const wasm = await call('GET', '/a.wasm.gz', { host: gameHost(id) });
  assert.equal(wasm.h['content-type'], 'application/wasm'); assert.equal(wasm.h['content-encoding'], 'gzip');
  await call('POST', `/g/${slug}/rate`, { cookie: player, form: { stars: 4 } });
  assert.equal((await call('POST', `/g/${slug}/rate`, { cookie: maker, form: { stars: 5 } })).code, 403, 'no rating your own game');
  await call('POST', `/g/${slug}/comment`, { cookie: player, form: { body: '<script>alert(1)</script>' } });
  const after_ = (await call('GET', `/g/${slug}`)).text;
  assert.ok(after_.includes('4.0') && !after_.includes('<script>alert'));
  for (let i = 0; i < 2; i++) await call('POST', `/api/games/${id}/play`, { cookie: player });
  assert.equal(get("SELECT COUNT(*) n FROM hits WHERE game_id=? AND kind='play'", id).n, 1, 'one play per visitor a day');
  await call('POST', '/u/maker/follow', { cookie: player, form: {} });
  assert.ok((await call('GET', '/following', { cookie: player })).text.includes(slug));
  for (const q of ['?q=test+game', '?q=MAKER', '?tag=two', '?genre=puzzle&on=web', '?sort=rated', '?made=html']) assert.ok((await call('GET', '/games' + q)).text.includes(`/g/${slug}`), q);
  assert.ok(!(await call('GET', '/games?q=%25')).text.includes(`/g/${slug}`), 'percent sign is not a wildcard');
  await call('POST', `/g/${slug}/report`, { cookie: player, form: { reason: 'It does not work' } });
  assert.ok((await call('GET', '/admin', { cookie: boss })).text.includes('It does not work'));
  await call('POST', `/admin/games/${id}/remove`, { cookie: boss, form: { note: 'Broken' } });
  assert.equal((await call('GET', `/g/${slug}`)).code, 404);
  assert.equal((await call('GET', '/', { host: gameHost(id) })).code, 404, 'files stop too');
  await call('POST', `/dashboard/${id}/delete`, { cookie: maker, form: {} });
  assert.deepEqual([fs.readdirSync(path.join(DIR, 'builds')), fs.readdirSync(path.join(DIR, 'media')), fs.readdirSync(path.join(DIR, 'tmp'))], [[], [], []], 'nothing left on disk');
});

test('people cannot touch games that are not theirs', async () => {
  const a = await account('anna'), b = await account('bela'), id = await draft(a, 'Private');
  for (const [m, u] of [['GET', `/dashboard/${id}`], ['POST', `/dashboard/${id}`], ['POST', `/dashboard/${id}/delete`], ['POST', `/api/games/${id}/files/web?name=a.zip`], ['POST', `/api/games/${id}/cover`]])
    assert.equal((await call(m, u, { cookie: b, ...(m === 'POST' && { form: { title: 'x' } }) })).code, 404, u);
  assert.equal((await call('POST', `/api/games/${id}/cover`, { body: PNG })).code, 401);
  assert.equal(get('SELECT title FROM games WHERE id=?', id).title, 'Private');
});

test('requests from other sites and unsafe redirects are refused', async () => {
  const c = await account('carl');
  for (const origin of ['https://evil.example', `http://g1.play.localhost:${PORT}`, 'null', undefined])
    assert.equal((await call('POST', '/settings', { cookie: c, form: { display_name: 'x' }, origin: origin ?? null })).code, 403, String(origin));
  for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example'])
    assert.equal((await call('POST', '/login', { form: { username: 'carl', password: 'a long test phrase', next } })).h.location, '/');
  assert.equal((await call('GET', '/', { host: 'evil.example' })).code, 421);
});

test('bad uploads are refused and leave nothing behind', async () => {
  const c = await account('dora'), id = await draft(c, 'Uploads'), web = (body, name = 'a.zip') => call('POST', `/api/games/${id}/files/web?name=${name}`, { cookie: c, body });
  assert.equal((await web(Buffer.from('not a zip'))).code, 400);
  assert.equal((await web(zip({ 'readme.txt': 'x' }))).code, 400, 'no index.html');
  assert.equal((await web(zip({ 'index.html': 'x' }), 'a.exe')).code, 400);
  const evil = zip({ 'index.html': 'x', 'aa/bb/pwned.txt': 'x' });
  for (let i; (i = evil.indexOf('aa/bb/')) >= 0;) evil.write('../../', i);
  assert.equal((await web(evil)).code, 400, 'path that climbs out');
  assert.equal((await web(zip({ 'index.html': 'x', 'zeros.bin': Buffer.alloc(8e6) }))).code, 413, 'zip bomb');
  assert.equal((await web(Buffer.alloc(3e6))).code, 413, 'too large');
  assert.equal((await call('POST', `/api/games/${id}/cover`, { cookie: c, body: '<svg onload="alert(1)"/>' })).code, 400, 'svg');
  assert.deepEqual([fs.readdirSync(path.join(DIR, 'builds')), fs.readdirSync(path.join(DIR, 'tmp'))], [[], []]);
  assert.ok(!fs.existsSync(path.join(DIR, 'pwned.txt')));
});

test('game addresses serve only that game, without cookies', async () => {
  const c = await account('emil'), id = await draft(c, 'Host'), other = await draft(c, 'Other');
  await call('POST', `/api/games/${id}/files/web?name=a.zip`, { cookie: c, body: zip({ 'index.html': '0123456789' }) });
  const at = (p, o) => call('GET', p, { host: gameHost(id), ...o });
  const ok = await at('/');
  assert.equal(ok.code, 200); assert.equal(ok.h['set-cookie'], undefined); assert.match(ok.h['content-security-policy'], /frame-ancestors http:\/\/localhost/);
  assert.equal((await at('/index.html', { headers: { range: 'bytes=2-4' } })).text, '234');
  assert.equal((await call('GET', '/', { host: gameHost(other).replace(/^g\d+/, `g${id}`) })).code, 404);
  for (const p of ['/..%2f..%2fplatform.db', '/%2e%2e/%2e%2e/platform.db', '/dashboard', '/login']) assert.equal((await at(p)).code, 404, p);
  assert.equal((await call('GET', '/static/..%2fserver.mjs')).code, 404);
});

test('every kind of game: HTML, React, Unity, Unreal, Godot', async () => {
  const c = await account('ivan');
  const send = async (files, { kind = 'web', name = 'a.zip' } = {}) => {
    const id = await draft(c, 'Kinds'), r = await call('POST', `/api/games/${id}/files/${kind}?name=${name}`, { cookie: c, body: Buffer.isBuffer(files) ? files : zip(files) });
    return { id, code: r.code, error: r.code === 200 ? '' : JSON.parse(r.text).error, engine: get('SELECT engine e FROM games WHERE id=?', id).e,
      at: (p, headers = {}) => call('GET', p, { host: gameHost(id), headers }) };
  };
  const one = await send(Buffer.from('<canvas></canvas>'), { name: 'game.html' });
  assert.equal((await one.at('/')).text, '<canvas></canvas>'); assert.equal(one.engine, 'html');

  const built = '<div id="root"></div><script type="module" src="/assets/index-a1.js"></script>', dev = '<div id="root"></div><script type="module" src="/src/main.jsx"></script>';
  const react = await send({ 'index.html': dev, 'package.json': '{}', 'src/main.jsx': 'x', 'node_modules/a/index.html': 'no', 'dist/index.html': built, 'dist/assets/index-a1.js': 'ok()' });
  assert.equal(react.engine, 'react'); assert.equal((await react.at('/')).text, built, 'the built page wins over the source');
  assert.equal((await react.at('/assets/index-a1.js')).text, 'ok()', 'addresses from the top work');
  assert.equal((await react.at('/level/2', { accept: 'text/html' })).text, built, 'router addresses open the game');
  assert.equal((await react.at('/assets/gone.js', { accept: 'text/html' })).code, 404);
  const tag = (await react.at('/')).h.etag; assert.equal((await react.at('/', { 'if-none-match': tag })).code, 304);
  assert.equal((await react.at('/assets/index-a1.js', { 'service-worker': 'script' })).code, 404);
  assert.match((await send({ 'index.html': dev, 'package.json': '{}', 'src/main.jsx': 'x' })).error, /npm run build/);

  const unity = await send({ 'Web/index.html': '<canvas>', 'Web/Build/Web.loader.js': 'x', 'Web/Build/Web.wasm.br': 'x', 'Web/Build/Web.data.gz': zlib.gzipSync('d') });
  assert.equal(unity.engine, 'unity'); assert.equal((await unity.at('/Build/Web.wasm.br')).h['content-encoding'], 'br');
  assert.equal((await unity.at('/')).h['cross-origin-embedder-policy'], undefined, 'only when needed');

  const ue4 = await send({ 'Tower-HTML5-Shipping.html': '<canvas>', 'Tower-HTML5-Shipping.wasmgz': zlib.gzipSync('w'), 'Tower-HTML5-Shipping.data.gz': zlib.gzipSync('d') });
  assert.equal(ue4.engine, 'unreal'); assert.equal((await ue4.at('/')).text, '<canvas>');
  const w = await ue4.at('/Tower-HTML5-Shipping.wasmgz'); assert.deepEqual([w.h['content-type'], w.h['content-encoding']], ['application/wasm', 'gzip']);
  assert.equal((await ue4.at('/Tower-HTML5-Shipping.data')).h['content-encoding'], 'gzip');
  assert.match((await send({ 'Tower/Tower.uproject': '{}', 'Tower/Content/a.uasset': 'x' })).error, /Package it in Unreal/);
  assert.match((await send({ 'Windows/Tower.exe': 'x' })).error, /under Windows/);
  assert.equal((await send({ 'Windows/Tower.exe': 'x' }, { kind: 'windows' })).code, 200);

  const godot = await send({ 'index.html': '<script>const GODOT_THREADS_ENABLED = true;</script>', 'index.pck': 'x', 'index.wasm': 'x' });
  assert.equal(godot.engine, 'godot'); assert.equal((await godot.at('/')).h['cross-origin-embedder-policy'], 'require-corp');
  assert.match((await send({ 'a.html': 'x', 'b.html': 'x' })).error, /Rename/);
});

test('AI tools: keys, deploying, play links and one-time uploads', async () => {
  const c = await account('gina'), page = await call('POST', '/connect', { cookie: c, form: { name: 'Test' } });
  const key = /box_[\w-]{43}/.exec(page.text)[0];
  assert.ok(!(await call('GET', '/connect', { cookie: c })).text.includes(key), 'shown once');
  assert.ok(!JSON.stringify(get('SELECT * FROM api_keys')).includes(key), 'stored as a hash');
  const rpc = (method, params, o = {}) => call('POST', '/mcp', { origin: null, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), headers: { authorization: `Bearer ${key}` }, ...o });
  const tool = async (name, args) => { const r = JSON.parse((await rpc('tools/call', { name, arguments: args })).text).result; return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  assert.equal((await rpc('ping', {}, { headers: {} })).code, 401);
  assert.equal((await rpc('ping', {}, { headers: { authorization: 'Bearer box_' + 'a'.repeat(43) } })).code, 401);
  assert.equal((await rpc('ping', {}, { origin: 'https://evil.example' })).code, 403);
  const files = [{ path: 'index.html', content: '<h1>AI game</h1>' }, { path: 'img/a.png', content: PNG.toString('base64'), encoding: 'base64' }];
  const d = await tool('deploy_game', { title: 'AI Game', files, touch: true });
  assert.equal(d.status, 'pending');
  const at = (link) => call('GET', link.replace(ORIGIN, ''));
  assert.equal((await at(d.play_link)).code, 200, 'link works before review, without an account');
  assert.equal((await at(d.play_link.split('?')[0])).code, 404, 'but not without its secret part');
  assert.ok(!(await call('GET', '/games')).text.includes('AI Game'), 'and it is not listed');
  assert.deepEqual((await call('GET', '/img/a.png', { host: gameHost(d.game_id) })).raw, PNG);
  for (const p of ['../x', '/etc/x', 'a/../../x', 'a\\\\b', '', './../x']) assert.ok((await tool('deploy_game', { title: 'Bad', files: [...files, { path: p, content: 'x' }] })).error, p);
  assert.ok((await tool('deploy_game', { title: 'Bad', files: [{ path: 'a.html', content: '' }] })).error);
  assert.equal(get("SELECT COUNT(*) n FROM games WHERE title='Bad'").n, 0, 'failed deploys leave no draft');
  const g = await tool('create_game', { title: 'Zip Game' });
  assert.equal((await tool('upload_files', { game_id: g.game_id, files })).play_link, null, 'no link while it is a draft');
  run('DELETE FROM files WHERE game_id=?', g.game_id);
  assert.ok((await tool('publish_game', { game_id: g.game_id })).error, 'nothing to publish yet');
  const up = await tool('get_upload_link', { game_id: g.game_id, kind: 'web', filename: 'b.zip' }), put = () => call('PUT', up.upload_url.replace(ORIGIN, ''), { origin: null, body: zip({ 'index.html': 'zip!' }) });
  assert.equal((await put()).code, 200); assert.equal((await put()).code, 404, 'works once');
  run("UPDATE users SET trusted=1 WHERE username='gina'");
  const live = await tool('publish_game', { game_id: g.game_id });
  assert.equal(live.status, 'live'); assert.equal(live.play_link, `${ORIGIN}/play/zip-game`); assert.equal((await at(live.play_link)).code, 200);
  await tool('update_game', { game_id: g.game_id, tagline: 'New line' });
  assert.deepEqual({ ...get('SELECT title, tagline FROM games WHERE id=?', g.game_id) }, { title: 'Zip Game', tagline: 'New line' });
  await tool('unpublish_game', { game_id: g.game_id }); assert.equal((await at(live.play_link)).code, 404);
  const anna = (await call('POST', '/login', { form: { username: 'anna', password: 'a long test phrase' } })).h['set-cookie'][0].split(';')[0];
  const other = await draft(anna, 'Not yours');
  for (const t of ['publish_game', 'unpublish_game', 'update_game']) assert.ok((await tool(t, { game_id: other })).error, t);
  await call('POST', `/connect/${get("SELECT id FROM api_keys").id}/delete`, { cookie: c, form: {} });
  assert.equal((await rpc('ping', {})).code, 401, 'removed key is dead');
});

test('accounts: passwords, sessions and suspension', async () => {
  const c = await account('fred');
  assert.ok(!get("SELECT password FROM users WHERE username='fred'").password.includes('phrase'));
  assert.equal((await call('POST', '/signup', { form: { username: 'FRED', email: 'x@test.dev', password: 'a long test phrase' } })).code, 400, 'names ignore case');
  assert.equal((await call('POST', '/login', { form: { username: 'fred', password: 'wrong' } })).code, 400);
  await call('POST', '/logout', { cookie: c, form: {} });
  assert.equal((await call('GET', '/settings', { cookie: c })).code, 303, 'old cookie is dead');
  let last; for (let i = 0; i < 11; i++) last = await call('POST', '/login', { form: { username: 'fred', password: 'wrong' } });
  assert.equal(last.code, 429);
  run("UPDATE users SET suspended=1 WHERE username='fred'");
  assert.equal((await call('GET', '/u/fred')).code, 404);
});
