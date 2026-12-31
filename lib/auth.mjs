import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.mjs';
import { get, run } from './db.mjs';

const scrypt = promisify(crypto.scrypt);
const OPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAYS = 30;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 32, OPT)).toString('hex')}`;
}
export async function checkPassword(password, stored) {
  // Unknown accounts take the same time, so sign-in does not reveal which names exist.
  const [salt, hash] = (stored || `${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 32, OPT);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex')) && !!stored;
}
const COOKIE = config.secure ? '__Host-session' : 'session';
const cookie = (value, age) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${config.secure ? '; Secure' : ''}`;

export function startSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  run('INSERT INTO sessions VALUES (?,?,?)', sha(token), userId, Date.now() + DAYS * 864e5);
  return cookie(token, DAYS * 86400);
}
const readToken = (req) =>
  (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
export function currentUser(req) {
  const t = readToken(req);
  return t ? get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.suspended = 0`, sha(t), Date.now()) : undefined;
}
export function endSession(req) {
  const t = readToken(req);
  if (t) run('DELETE FROM sessions WHERE token_hash = ?', sha(t));
  return cookie('', 0);
}

/* Keys for AI tools, and one-time upload addresses. Only hashes are stored. */
export function makeKey(userId, name) {
  const key = `box_${crypto.randomBytes(32).toString('base64url')}`;
  run('INSERT INTO api_keys (user_id,name,key_hash,created_at) VALUES (?,?,?,?)', userId, name, sha(key), Date.now());
  return key;
}
export function keyUser(req) {
  const key = /^Bearer (box_[\w-]{43})$/i.exec(req.headers.authorization || '')?.[1];
  const u = key && get('SELECT u.*, k.id key_id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=? AND u.suspended=0', sha(key));
  if (u) run('UPDATE api_keys SET used_at=? WHERE id=?', Date.now(), u.key_id);
  return u;
}
export function makeTicket(gameId, kind, name) {
  const t = crypto.randomBytes(24).toString('base64url');
  run('DELETE FROM tickets WHERE expires_at < ?', Date.now());
  run('INSERT INTO tickets VALUES (?,?,?,?,?)', sha(t), gameId, kind, name, Date.now() + 15 * 6e4);
  return t;
}
/** Hands out a ticket once: reading it also deletes it. */
export const takeTicket = (t) => get('DELETE FROM tickets WHERE hash=? AND expires_at > ? RETURNING *', sha(t), Date.now());

const buckets = new Map();
export function allow(key, max, minutes) {
  const now = Date.now();
  if (buckets.size > 20000) for (const [k, b] of buckets) if (b.until < now) buckets.delete(k);
  let b = buckets.get(key);
  if (!b || b.until < now) buckets.set(key, (b = { n: 0, until: now + minutes * 6e4 }));
  return ++b.n <= max;
}
export const ipOf = (req) =>
  (config.trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;

run('INSERT OR IGNORE INTO secrets VALUES (?,?)', 'visitor', crypto.randomBytes(32).toString('hex'));
const secret = get("SELECT value FROM secrets WHERE name = 'visitor'").value;
/** Counts a visitor once per game per day. Only a keyed hash is stored, never the address. */
export function hit(req, gameId, kind) {
  const day = Math.floor(Date.now() / 864e5);
  const who = crypto.createHmac('sha256', secret)
    .update(`${day}|${ipOf(req)}|${req.headers['user-agent'] || ''}`).digest('base64url').slice(0, 16);
  run('INSERT OR IGNORE INTO hits VALUES (?,?,?,?)', gameId, kind, day, who);
}
