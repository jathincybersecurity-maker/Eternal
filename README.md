# Eternal

A website where anyone can sign up, upload a game and let people play it. Node 20 or newer.

    npm install
    npm run seed        # four sample games (npm run seed -- remove takes them away)
    npm start           # http://localhost:5230
    npm test

Make yourself the reviewer after signing up on the site: `npm run admin -- make <username>`

## How it fits together

- `server.mjs`: every address on the site. `lib/`: settings, database, accounts, uploads, pages.
- On the web, Supabase holds the logins (Auth), the data (Postgres) and the files (a private Storage bucket). Vercel runs the site.
- On your own computer it needs neither: the same database runs inside Node (PGlite), and everything is kept in
  `~/Library/Application Support/game-platform` on a Mac (`data/` elsewhere, or set `DATA_DIR`). Stop the site before you back that folder up or run `seed` or `admin`.
- A creator's first game waits for review. After one approval, later games go live at once.
- Uploaded games run at a second address, never on the site's own, and each in a browser sandbox of its own.
  This is the main protection: a harmful game can reach neither a visitor's sign-in nor another game. Never add `allow-same-origin` to it.
- An upload goes straight from the browser to the storage, then the site checks and unpacks it.

## What can be uploaded

| Made with | How it is played | What to upload |
|---|---|---|
| HTML, JavaScript | Browser | The folder with `index.html`, or one `.html` file |
| React, Vite, Next.js, Vue | Browser | The built folder: `dist`, `build` or `out`. Source code is refused with a hint |
| Unity | Browser or download | The Web (WebGL) build folder; Gzip and Brotli work |
| Godot | Browser or download | The Web export |
| Unreal 5 | Download | A zip of the packaged game. There is no built-in browser export |
| Unreal 4 HTML5 | Browser | The HTML5 build folder (tested with imitation files only) |

Creators choose only "Made with code" or "Made with a game engine". `lib/builds.mjs` finds the start page and recognises the engine. Builds with threads are refused with a hint, because they need an address of their own.
The sandbox has no storage, so `lib/shim.js` gives games a working `localStorage`, kept per game in the player's browser (up to 500 KB). IndexedDB is not available, so Unity and Godot saves are lost when the page closes. Games that change the page address (React Router) should use hash routes.

## Play and Upload

The site has two sections, switched in the bar at the top.
**Play** (`/`) is a wall of game pictures. `home()` in `lib/views.mjs` decides tile sizes: big tiles for up to 7 games, a dense wall above that. Cells keep the 63:50 cover shape, so covers are never cropped. `/random` opens a random live game.
**Upload** (`/upload`) starts a new game. "My games" and "Connect AI tools" sit beside it as tabs.
There is one bright theme. Fonts are Lilita One and Figtree, both under the Open Font License.

## AI tools and play links

- Creators make a private key at `/connect` and add `<site>/mcp` to their AI tool (MCP over HTTP, key sent as a Bearer header).
  Tools: list, create, deploy, update, upload, publish and unpublish. Deleting is only possible on the site.
- Text files are sent straight through MCP (4 MB per request). Bigger builds use a one-time upload address and `curl`.
- `/play/<name>` opens a game directly. Before a creator's first review the link also needs its secret `?k=` part
  and shows a "Not reviewed yet" note. Unpublishing or taking a game down stops the link.
- Claude on the web and ChatGPT connect with OAuth and need a public HTTPS address. OAuth is not built yet.

## Put it online

1. **Supabase**: make a project. Copy the project URL, a secret key (`sb_secret_...`) and the *Transaction pooler* connection string.
2. **Vercel**: import the GitHub repository. In Settings, Domains, give the project **two** addresses, for example `NAME.vercel.app` and `NAME-play.vercel.app`.
3. In Settings, Environment Variables, fill in the five names from `.env.example`, for Production. Never put the values in the code.
4. Deploy. The first visit makes the tables, the storage and the sample games.
5. Sign up on the site, then make yourself the reviewer in Supabase's SQL editor: `update users set is_admin = 1 where username = '...';`

In Supabase, Authentication, Rate Limits, turn on IP address forwarding, so that all visitors do not share one sign-in limit.
Set `DATABASE_CA` to Supabase's certificate (Database settings) to have the database's identity checked too; without it the connection is encrypted but not checked.

Free plan limits: 50 MB per stored file and 1 GB of files in all. A browser game may be up to 150 MB: the upload page sends it in parts, but no single file inside it may be over 50 MB. Split game data into pieces under 10 MB, so Vercel's network can keep them and Supabase's monthly traffic is not used up.

## Settings (environment variables)

Needed online: `SITE_ORIGIN`, `GAMES_ORIGIN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `DATABASE_PASSWORD` with `DATABASE_HOST` (the host of Supabase's transaction pooler). `DATABASE_URL`, the whole address, works in place of the last two.
Optional: `SITE_NAME`, `PORT`, `BIND`, `DATA_DIR`, `DATABASE_CA`, `SUPABASE_BUCKET`, `SAMPLES=0` (no sample games), `TRUST_PROXY=1` (only behind your own proxy),
`MAX_WEB_MB` (150), `MAX_UPLOAD_MB` (50), `MAX_OBJECT_MB` (50), `MAX_UNPACKED_MB` (200), `USER_QUOTA_MB` (250), `TOTAL_QUOTA_MB` (900).

## Still missing before a public launch

1. Email: address confirmation and "forgot password" are not built.
2. A virus scanner for downloads. Files are not scanned now, and the site says so.
3. Terms, a privacy policy and a contact for copyright complaints.
4. Backups. Supabase's free plan makes none.

Payments are not built. Every game is free.
