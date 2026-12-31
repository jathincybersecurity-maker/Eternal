import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const MB = 1e6; // the same MB that Finder shows

export const config = {
  name: env.SITE_NAME || 'Eternal',
  port: Number(env.PORT || 5230),
  bind: env.BIND || '127.0.0.1',
  // The site itself. Sign-in cookies belong to this host only.
  origin: env.SITE_ORIGIN || `http://localhost:${env.PORT || 5230}`,
  // Uploaded games run on <game id>.<gamesHost>. In production this MUST be a different
  // domain from the site, so that an uploaded game can never read a visitor's session.
  gamesHost: env.GAMES_HOST || `play.localhost:${env.PORT || 5230}`,
  // Not in the project folder: on a Mac the Desktop may sync to iCloud, which can damage a live database.
  dataDir: path.resolve(env.DATA_DIR || (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support/game-platform') : path.join(ROOT, 'data'))),
  trustProxy: env.TRUST_PROXY === '1',
  maxUpload: Number(env.MAX_UPLOAD_MB || 2000) * MB, // downloads
  maxWeb: Number(env.MAX_WEB_MB || 500) * MB, // browser games
  maxUnpacked: Number(env.MAX_UNPACKED_MB || 1000) * MB,
  maxFiles: 5000,
  maxImage: 5 * MB,
  userQuota: Number(env.USER_QUOTA_MB || 5000) * MB,
  // Uploads are refused when the disk would drop below this.
  keepFree: Number(env.KEEP_FREE_MB || 1000) * MB,
};
const site = new URL(config.origin);
config.secure = site.protocol === 'https:';
config.siteHost = site.host;
// The key makes the address of a draft impossible to guess. It stays the same when a game is
// updated, so players keep their saves, and changes when a game is unpublished.
config.gameUrl = (g) => `${site.protocol}//g${g.id}-${g.share_key}.${config.gamesHost}/`;
config.gamesCsp = `${site.protocol}//*.${config.gamesHost}`;
