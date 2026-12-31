/* Four small games so a new site is not empty. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './config.mjs';
import { get, all, run } from './db.mjs';
import { saveFiles, saveImage, deleteGame } from './uploads.mjs';

const GAMES = [
  ['kite-cut', 'Kite Cut', 'Keep your kite in the air above the rooftops.', 'The evening wind is good and the whole street is flying. Climb, dip and slip between the towers without snapping your line. Each gap you clear makes the wind faster.', 'Space, up arrow or tap to climb.', 'arcade', 'wide', 1, '#8a3b52', 'one button, high score, kites'],
  ['auto-rush', 'Auto Rush', 'Three lanes, one auto-rickshaw, no brakes.', 'You are late and the road is full. Change lanes, slip past the cars and see how far you get. Traffic gets thicker the longer you last.', 'Left and right arrows, or tap a side of the screen.', 'racing', 'tall', 1, '#17803d', 'endless, high score, driving'],
  ['brick-by-brick', 'Brick by Brick', 'A ball, a bat and a wall that has to go.', 'Fifty-five bricks and three balls. Hit with the edge of the bat to aim, and try to get the ball behind the wall.', 'Move with the mouse or arrow keys. Click or press Space to start.', 'arcade', 'wide', 0, '#e4572e', 'classic, high score'],
  ['lights-home', 'Lights Home', 'Light every window before bed.', 'Touching a window switches it and its neighbours. Find the order that leaves the whole house lit. Every house takes a little more thought than the last.', 'Tap a window, or use the arrow keys and Space.', 'puzzle', 'square', 1, '#3c4d82', 'logic, relaxing, one more go'],
];

const owner = () => get("SELECT * FROM users WHERE username='samples'");
export async function removeSamples() {
  const u = await owner(); if (!u) return;
  for (const g of await all('SELECT * FROM games WHERE owner_id=?', u.id)) await deleteGame(g);
  await run('DELETE FROM users WHERE id=?', u.id);
}
/** Returns false when they are there already. The account has no password, so nobody can sign in to it. */
export async function addSamples() {
  if (await owner()) return false;
  const now = Date.now();
  const u = await get('INSERT INTO users (username,email,display_name,bio,trusted,created_at) VALUES (?,?,?,?,1,?) ON CONFLICT DO NOTHING RETURNING id', 'samples', 'samples@example.invalid',
    'Sample games', 'Small games that come with the site for testing. Nobody can sign in to this account.', now);
  if (!u) return false;
  for (const [i, [slug, title, tagline, description, controls, genre, shape, touch, colour, tags]] of GAMES.entries()) {
    const file = (f) => fs.readFile(path.join(ROOT, 'samples', slug, f));
    const { id } = await get(`INSERT INTO games (owner_id,slug,title,tagline,description,controls,genre,shape,touch,colour,share_key,sample,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?) RETURNING id`,
      u.id, slug, title, tagline, description, controls, genre, shape, touch, colour, crypto.randomBytes(9).toString('hex'), now, now);
    await saveFiles({ id, owner_id: u.id }, [{ path: 'index.html', content: String(await file('index.html')) }]);
    for (const t of tags.split(', ')) await run('INSERT INTO tags VALUES (?,?)', id, t);
    await run("UPDATE games SET cover=?, status='live', published_at=? WHERE id=?", (await saveImage(await file('cover.png'))).name, now - i * 1000, id);
  }
  return true;
}
