import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.mjs';
import { get, run } from './db.mjs';
import { UserError } from './uploads.mjs';

const DAYS = 30;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/* ---------- Passwords: Supabase Auth keeps and checks them. Without Supabase they are hashed here. ---------- */
const scrypt = promisify(crypto.scrypt), OPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 32, OPT)).toString('hex')}`;
}
async function gotrue(method, where, body, ip) {
  const r = await fetch(`${config.supabaseUrl}/auth/v1${where}`, { method, headers: { ...config.supabaseHeaders, 'Content-Type': 'application/json', ...(ip && { 'Sb-Forwarded-For': ip }) }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data, code: data.error_code || data.code || data.error || '' };
}
const broken = (r) => new Error(`Supabase sign-in service: ${r.status} ${r.code}`);
/** Makes the login. Returns the columns to store with the user, or a reason it was refused. */
export async function createLogin(email, password) {
  if (!config.supabaseUrl) return { auth_id: null, password: await hashPassword(password) };
  const r = await gotrue('POST', '/admin/users', { email, password, email_confirm: true });
  if (r.ok) return { auth_id: r.data.id, password: null };
  if (r.code === 'email_exists' || r.code === 'user_already_exists') return { refused: 'That email already has an account. Sign in instead.' };
  if (r.code === 'weak_password') return { refused: 'That password is too easy to guess. Choose another.' };
  if (r.code === 'email_address_invalid' || r.code === 'validation_failed') return { refused: 'That email address does not look right.' };
  throw broken(r);
}
export const dropLogin = (authId) => config.supabaseUrl && authId && gotrue('DELETE', `/admin/users/${authId}`);
export async function checkPassword(password, user, ip) {
  if (config.supabaseUrl) {
    // Unknown accounts are asked about as well, so sign-in does not reveal which names exist.
    const r = await gotrue('POST', '/token?grant_type=password', { email: user?.auth_id ? user.email : 'nobody@example.invalid', password: password || ' ' }, ip);
    if (r.status === 429) throw new UserError('Many people are signing in right now. Wait a minute and try again.', 429);
    if (r.ok) return !!user?.auth_id && r.data.user?.id === user.auth_id;
    if (r.status === 400 || r.status === 422) return false;
    throw broken(r);
  }
  const [salt, hash] = (user?.password || `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 32, OPT);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex')) && !!user?.password;
}
export async function setPassword(user, password) {
  if (!config.supabaseUrl) return void await run('UPDATE users SET password=? WHERE id=?', await hashPassword(password), user.id);
  const r = await gotrue('PUT', `/admin/users/${user.auth_id}`, { password });
  if (r.code === 'weak_password') return 'That password is too easy to guess. Choose another.';
  if (r.code === 'same_password') return 'That is already your password.';
  if (!r.ok) throw broken(r);
}

/* ---------- Sessions: our own, so suspending someone signs them out at once ---------- */
const COOKIE = config.secure ? '__Host-session' : 'session';
const cookie = (value, age) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${config.secure ? '; Secure' : ''}`;

export async function startSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  await run('INSERT INTO sessions VALUES (?,?,?)', sha(token), userId, Date.now() + DAYS * 864e5);
  return cookie(token, DAYS * 86400);
}
const readToken = (req) =>
  (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
export async function currentUser(req) {
  const t = readToken(req);
  return t ? get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.suspended = 0`, sha(t), Date.now()) : undefined;
}
export async function endSession(req) {
  const t = readToken(req);
  if (t) await run('DELETE FROM sessions WHERE token_hash = ?', sha(t));
  return cookie('', 0);
}

/* ---------- Keys for AI tools, and one-time upload tickets. Only hashes are stored. ---------- */
export async function makeKey(userId, name) {
  const key = `box_${crypto.randomBytes(32).toString('base64url')}`;
  await run('INSERT INTO api_keys (user_id,name,key_hash,created_at) VALUES (?,?,?,?)', userId, name, sha(key), Date.now());
  return key;
}
export async function keyUser(req) {
  const key = /^Bearer (box_[\w-]{43})$/i.exec(req.headers.authorization || '')?.[1];
  const u = key && await get('SELECT u.*, k.id key_id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=? AND u.suspended=0', sha(key));
  if (u) await run('UPDATE api_keys SET used_at=? WHERE id=?', Date.now(), u.key_id);
  return u;
}
export async function makeTicket(gameId, kind, name, incoming, minutes) {
  const t = crypto.randomBytes(24).toString('base64url');
  await run('INSERT INTO tickets VALUES (?,?,?,?,?,?)', sha(t), gameId, kind, name, incoming, Date.now() + minutes * 6e4);
  return t;
}
/** Hands out a ticket once: reading it also deletes it. */
export const takeTicket = (t) => get('DELETE FROM tickets WHERE hash=? AND expires_at > ? RETURNING *', sha(t), Date.now());

/** Counts tries in the database, because on the web many copies of this server run side by side. */
export async function allow(key, max, minutes) {
  const now = Date.now();
  if (Math.random() < .01) await run('DELETE FROM limits WHERE until < ?', now);
  const r = await get(`INSERT INTO limits AS l VALUES (?,1,?) ON CONFLICT (key) DO UPDATE SET
    n = CASE WHEN l.until < ? THEN 1 ELSE l.n + 1 END, until = CASE WHEN l.until < ? THEN excluded.until ELSE l.until END RETURNING n`, sha(key), now + minutes * 6e4, now, now);
  return r.n <= max;
}
export const ipOf = (req) =>
  (config.trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;

let secret;
/** Counts a visitor once per game per day. Only a keyed hash is stored, never the address. */
export async function hit(req, gameId, kind) {
  secret ||= (await get("SELECT value FROM secrets WHERE name='visitor'")).value;
  const day = Math.floor(Date.now() / 864e5);
  const who = crypto.createHmac('sha256', secret)
    .update(`${day}|${ipOf(req)}|${req.headers['user-agent'] || ''}`).digest('base64url').slice(0, 16);
  await run('INSERT INTO hits VALUES (?,?,?,?) ON CONFLICT DO NOTHING', gameId, kind, day, who);
}
