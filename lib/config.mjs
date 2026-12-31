import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const MB = 1e6; // the same MB that Finder shows
const port = Number(env.PORT || 5230);
const clean = (u) => u.replace(/\/+$/, '');

// Easiest: give the database password and the pooler's host name, and the address is put together here.
// Any character works in the password. These two win over DATABASE_URL.
const fromPassword = () => {
  const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(env.SUPABASE_URL || '')?.[1];
  return env.DATABASE_PASSWORD && env.DATABASE_HOST && ref
    ? `postgresql://postgres.${ref}:${encodeURIComponent(env.DATABASE_PASSWORD.trim())}@${env.DATABASE_HOST.trim()}:6543/postgres` : '';
};

export const config = {
  name: env.SITE_NAME || 'Eternal',
  port, bind: env.BIND || '127.0.0.1',
  // The site itself. Sign-in cookies belong to this host only.
  origin: clean(env.SITE_ORIGIN || `http://localhost:${port}`),
  // Uploaded games run here. It MUST be a different site from the one above, so a game can never
  // read a visitor's session. Two names under vercel.app count as different sites.
  gamesOrigin: clean(env.GAMES_ORIGIN || `http://play.localhost:${port}`),
  // Supabase. Without these the site runs on this computer alone, with its own database and folder.
  databaseUrl: fromPassword() || env.DATABASE_URL || env.POSTGRES_URL || '',
  supabaseUrl: clean(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || ''),
  supabaseKey: env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '',
  bucket: env.SUPABASE_BUCKET || 'eternal',
  // Not in the project folder: on a Mac the Desktop may sync to iCloud, which can damage a live database.
  dataDir: path.resolve(env.DATA_DIR || (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support/game-platform') : path.join(ROOT, 'data'))),
  hosted: !!env.VERCEL,
  trustProxy: env.TRUST_PROXY === '1' || !!env.VERCEL,
  samples: env.SAMPLES !== '0',
  // Supabase's free plan takes files up to 50 MB and holds 1 GB in all. Raise these on a paid plan.
  maxUpload: Number(env.MAX_UPLOAD_MB || 50) * MB, // downloads
  maxWeb: Number(env.MAX_WEB_MB || 150) * MB, // browser games; above maxObject they are sent in parts
  maxObject: Number(env.MAX_OBJECT_MB || 50) * MB, // one file inside a browser game
  maxUnpacked: Number(env.MAX_UNPACKED_MB || 200) * MB,
  maxFiles: 3000,
  maxImage: 5 * MB,
  userQuota: Number(env.USER_QUOTA_MB || 250) * MB,
  totalQuota: Number(env.TOTAL_QUOTA_MB || 900) * MB,
};
const site = new URL(config.origin), games = new URL(config.gamesOrigin);
if (site.host === games.host) throw new Error('GAMES_ORIGIN must be a different address from SITE_ORIGIN.');
if (config.hosted && !(config.databaseUrl && config.supabaseUrl && config.supabaseKey && env.SITE_ORIGIN && env.GAMES_ORIGIN))
  throw new Error('Set DATABASE_PASSWORD and DATABASE_HOST (or DATABASE_URL), SUPABASE_URL, SUPABASE_SECRET_KEY, SITE_ORIGIN and GAMES_ORIGIN. See README.md.');
if (!!config.supabaseUrl !== !!config.supabaseKey) throw new Error('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, or neither.');
config.secure = site.protocol === 'https:';
config.siteHost = site.host;
config.gamesHost = games.host;
// The new kind of secret key goes in one header only; the old kind is needed in both.
config.supabaseHeaders = { apikey: config.supabaseKey, ...(!config.supabaseKey.startsWith('sb_') && { Authorization: `Bearer ${config.supabaseKey}` }) };
// The key makes the address of a draft impossible to guess, and changes when a game is unpublished.
// The version after it changes with every upload, so a player never gets a mix of old and new files.
config.gameUrl = (g, f) => `${config.gamesOrigin}/g${g.id}-${g.share_key}/${f.token.slice(0, 8)}/`;
