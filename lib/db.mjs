import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';

for (const d of ['', 'media', 'builds', 'files', 'tmp']) fs.mkdirSync(path.join(config.dataDir, d), { recursive: true });
export const db = new Database(path.join(config.dataDir, 'platform.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
  display_name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0, suspended INTEGER NOT NULL DEFAULT 0,
  trusted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', controls TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT 'other', shape TEXT NOT NULL DEFAULT 'wide',
  touch INTEGER NOT NULL DEFAULT 0, colour TEXT NOT NULL DEFAULT '#2742c9', cover TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','live','removed')),
  mod_note TEXT NOT NULL DEFAULT '', sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, published_at INTEGER);
CREATE INDEX IF NOT EXISTS games_status ON games(status, published_at);
CREATE TABLE IF NOT EXISTS tags (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, tag TEXT NOT NULL,
  PRIMARY KEY (game_id, tag));
CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  file TEXT NOT NULL, size INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('web','windows','mac','linux','android')),
  name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, size INTEGER NOT NULL,
  sha256 TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (game_id, kind));
CREATE TABLE IF NOT EXISTS ratings (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), PRIMARY KEY (game_id, user_id));
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS follows (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, creator_id));
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', open INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hits (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, day INTEGER NOT NULL, who TEXT NOT NULL,
  PRIMARY KEY (game_id, kind, day, who)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE IF NOT EXISTS tickets (
  hash TEXT PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, name TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// Added after the first version: the secret part of a play link while a game waits for review.
if (!db.pragma('table_info(games)').some((c) => c.name === 'share_key')) db.exec('ALTER TABLE games ADD COLUMN share_key TEXT');
const add = (table, name, type) => { if (!db.pragma(`table_info(${table})`).some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`); };
add('games', 'engine', "TEXT NOT NULL DEFAULT ''");
add('games', 'threads', 'INTEGER NOT NULL DEFAULT 0');
add('files', 'isolate', 'INTEGER NOT NULL DEFAULT 0');
add('files', 'count', 'INTEGER NOT NULL DEFAULT 1');
db.exec("UPDATE games SET share_key=lower(hex(randomblob(9))) WHERE share_key IS NULL");

const cache = new Map();
const prep = (sql) => cache.get(sql) || (cache.set(sql, db.prepare(sql)), cache.get(sql));
export const get = (sql, ...p) => prep(sql).get(...p);
export const all = (sql, ...p) => prep(sql).all(...p);
export const run = (sql, ...p) => prep(sql).run(...p);
