// npm run seed            adds the sample games
// npm run seed -- remove  deletes them again, with their account
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../lib/config.mjs';
import { get, all, run } from '../lib/db.mjs';
import { hashPassword } from '../lib/auth.mjs';
import { saveBuild, saveImage, deleteGame } from '../lib/uploads.mjs';

const old = get("SELECT * FROM users WHERE username='samples'");
if (process.argv[2] === 'remove') {
  if (old) { for (const g of all('SELECT * FROM games WHERE owner_id=?', old.id)) await deleteGame(g); run('DELETE FROM users WHERE id=?', old.id); }
  console.log('Sample games removed.'); process.exit();
}
if (old) { console.log('The sample games are already there.'); process.exit(); }
const GAMES = [
  ['kite-cut', 'Kite Cut', 'Keep your kite in the air above the rooftops.', 'The evening wind is good and the whole street is flying. Climb, dip and slip between the towers without snapping your line. Each gap you clear makes the wind faster.', 'Space, up arrow or tap to climb.', 'arcade', 'wide', 1, '#8a3b52', 'one button, high score, kites'],
  ['auto-rush', 'Auto Rush', 'Three lanes, one auto-rickshaw, no brakes.', 'You are late and the road is full. Change lanes, slip past the cars and see how far you get. Traffic gets thicker the longer you last.', 'Left and right arrows, or tap a side of the screen.', 'racing', 'tall', 1, '#17803d', 'endless, high score, driving'],
  ['brick-by-brick', 'Brick by Brick', 'A ball, a bat and a wall that has to go.', 'Fifty-five bricks and three balls. Hit with the edge of the bat to aim, and try to get the ball behind the wall.', 'Move with the mouse or arrow keys. Click or press Space to start.', 'arcade', 'wide', 0, '#e4572e', 'classic, high score'],
  ['lights-home', 'Lights Home', 'Light every window before bed.', 'Touching a window switches it and its neighbours. Find the order that leaves the whole house lit. Every house takes a little more thought than the last.', 'Tap a window, or use the arrow keys and Space.', 'puzzle', 'square', 1, '#3c4d82', 'logic, relaxing, one more go'],
];
const upload = (f) => Object.assign(fs.createReadStream(f), { headers: { 'content-length': String(fs.statSync(f).size) } });
const now = Date.now();
const uid = run('INSERT INTO users (username,email,password,display_name,bio,trusted,created_at) VALUES (?,?,?,?,?,1,?)', 'samples', 'samples@example.invalid',
  await hashPassword(crypto.randomBytes(24).toString('hex')), 'Sample games', 'Small games that come with the site for testing. Nobody can sign in to this account.', now).lastInsertRowid;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
let i = 0;
for (const [slug, title, tagline, description, controls, genre, shape, touch, colour, tags] of GAMES) {
  const zip = path.join(tmp, slug + '.zip');
  execFileSync('zip', ['-qj', zip, path.join(ROOT, 'samples', slug, 'index.html')]);
  const id = run(`INSERT INTO games (owner_id,slug,title,tagline,description,controls,genre,shape,touch,colour,status,sample,created_at,updated_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,'live',1,?,?,?)`,
    uid, slug, title, tagline, description, controls, genre, shape, touch, colour, now, now, now - i++ * 1000).lastInsertRowid;
  run('UPDATE games SET cover=? WHERE id=?', (await saveImage(upload(path.join(ROOT, 'samples', slug, 'cover.png')))).name, id);
  await saveBuild(upload(zip), { id, owner_id: uid }, 'web', slug + '.zip');
  for (const t of tags.split(', ')) run('INSERT INTO tags VALUES (?,?)', id, t);
}
fs.rmSync(tmp, { recursive: true });
console.log(`${GAMES.length} sample games added.`);
