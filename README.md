# Eternal

A website where anyone can sign up, upload a game and let people play it. Node 20 or newer.

    npm install
    npm run seed        # four sample games (npm run seed -- remove takes them away)
    npm start           # http://localhost:5230
    npm test

Make yourself the reviewer after signing up on the site: `npm run admin -- make <username>`

## How it fits together

- `server.mjs`: every address on the site. `lib/`: settings, database, accounts, uploads, pages.
- The database, pictures and uploaded games are kept outside the project, in
  `~/Library/Application Support/game-platform` on a Mac (`data/` elsewhere, or set `DATA_DIR`). Back that folder up.
  Do not put it on the Desktop or in Documents: iCloud syncing can damage a live database.
- A creator's first game waits for review. After one approval, later games go live at once.
- Uploaded games run on their own address (`g<id>-<key>.play.localhost`), never on the site's own.
  This is the main protection: a harmful game cannot read a visitor's sign-in.

## What can be uploaded

| Made with | How it is played | What to upload |
|---|---|---|
| HTML, JavaScript | Browser | The folder with `index.html`, or one `.html` file |
| React, Vite, Next.js, Vue | Browser | The built folder: `dist`, `build` or `out`. Source code is refused with a hint |
| Unity | Browser or download | The Web (WebGL) build folder; Gzip and Brotli work |
| Godot | Browser or download | The Web export |
| Unreal 5 | Download | A zip of the packaged game. There is no built-in browser export |
| Unreal 4 HTML5 | Browser | The HTML5 build folder (tested with imitation files only) |

Creators choose only "Made with code" or "Made with a game engine". `lib/builds.mjs` finds the start page and recognises the engine. Builds with threads get the headers they need.
Each game sits at the top of its own address, and players keep their saves when it is updated.

## Play and Upload

The site has two sections, switched in the bar at the top.
**Play** (`/`) is a wall of game pictures. `home()` in `lib/views.mjs` decides tile sizes: big tiles for up to 7 games, a dense wall above that. Cells keep the 63:50 cover shape, so covers are never cropped. `/random` opens a random live game.
**Upload** (`/upload`) starts a new game. "My games" and "Connect AI tools" sit beside it as tabs.
There is one bright theme. Fonts are Lilita One and Figtree, both under the Open Font License.

## AI tools and play links

- Creators make a private key at `/connect` and add `<site>/mcp` to their AI tool (MCP over HTTP, key sent as a Bearer header).
  Tools: list, create, deploy, update, upload, publish and unpublish. Deleting is only possible on the site.
- Text files are sent straight through MCP (12 MB per request). Bigger builds use a one-time upload address and `curl`.
- `/play/<name>` opens a game directly. Before a creator's first review the link also needs its secret `?k=` part
  and shows a "Not reviewed yet" note. Unpublishing or taking a game down stops the link.
- Claude on the web and ChatGPT connect with OAuth and need a public HTTPS address. OAuth is not built yet.

## Settings (environment variables)

`SITE_NAME`, `PORT`, `BIND`, `DATA_DIR`, `SITE_ORIGIN`, `GAMES_HOST`, `TRUST_PROXY=1` (only behind your own proxy),
`MAX_WEB_MB` (500, browser games), `MAX_UPLOAD_MB` (2000, downloads), `MAX_UNPACKED_MB` (1000), `USER_QUOTA_MB` (5000), `KEEP_FREE_MB` (1000).

## Before it goes on the internet

1. Two domains: one for the site, a different one for games, with `*.` DNS and HTTPS for the games domain.
2. Email: address confirmation and "forgot password" are not built.
3. A virus scanner for downloads. Files are not scanned now, and the site says so.
4. Terms, a privacy policy and a contact for copyright complaints.
5. Backups, and storage that can grow.

Payments are not built. Every game is free.
