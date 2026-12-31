/* MCP over Streamable HTTP, stateless: one JSON answer per POST. Creators sign in with a private key. */
import { config } from './config.mjs';
import { ENGINES } from './builds.mjs';
import { UserError, EXT } from './uploads.mjs';
import { GENRES, SHAPES } from './views.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const str = (description, more = {}) => ({ type: 'string', description, ...more });
const id = { type: 'integer', description: 'Game id, from list_my_games or create_game' };
const DETAILS = {
  title: str('Up to 60 characters'), tagline: str('One-line summary, up to 120 characters'), description: str('Plain text, no Markdown'), controls: str('How to play, plain text'),
  genre: str('', { enum: Object.keys(GENRES) }), tags: str('Up to 8 tags separated by commas'), shape: str('Screen shape: wide 16:9, square, or tall 9:16', { enum: Object.keys(SHAPES) }),
  engine: str('What it was made with. Found from the files if left out', { enum: Object.keys(ENGINES) }),
  threads: { type: 'boolean', description: 'True only if the game needs SharedArrayBuffer and it was not found automatically' },
  touch: { type: 'boolean', description: 'True only if the game works with touch on a phone' }, colour: str('Tile colour as #rrggbb'),
};
const FILES = { type: 'array', minItems: 1, description: 'Every file of the browser game. One must be index.html. Send files a browser can run as they are: for React, Vite or TypeScript run the build first and send the output folder, never the source. Replaces the whole earlier upload.',
  items: { type: 'object', required: ['path', 'content'], properties: { path: str('For example index.html or js/game.js'), content: str('File content'), encoding: str('Default utf8. Use base64 for pictures and sounds', { enum: ['utf8', 'base64'] }) } } };
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const READ = { readOnlyHint: true };
const SAFE = { readOnlyHint: false, destructiveHint: false }, REPLACES = { readOnlyHint: false, destructiveHint: true };

export const TOOLS = [
  { name: 'list_my_games', description: 'List your games with status, links, plays and downloads.', inputSchema: obj({}), annotations: READ },
  { name: 'deploy_game', description: `Put a new browser game online in one step from text files, and get a link that opens the game directly. Best for games written in this chat, up to about 8 MB. For a zip or a large build (Unity, Godot), use create_game, then get_upload_link, then publish_game. Makes the game public to anyone with the link, so only call it when the person asked to deploy or publish.`,
    inputSchema: obj({ ...DETAILS, files: FILES }, ['title', 'files']), annotations: SAFE },
  { name: 'create_game', description: 'Create a private draft without files.', inputSchema: obj(DETAILS, ['title']), annotations: SAFE },
  { name: 'update_game', description: 'Change the details of a game. Fields you leave out stay as they are.', inputSchema: obj({ game_id: id, ...DETAILS }, ['game_id']), annotations: REPLACES },
  { name: 'upload_files', description: 'Send or replace the browser version of an existing game as text files. If the game is already live, players get the new version at once.', inputSchema: obj({ game_id: id, files: FILES }, ['game_id', 'files']), annotations: REPLACES },
  { name: 'get_upload_link', description: `Get a one-time address to send a file from the person's computer: a zipped browser build, a download, a cover or a picture. Returns a curl command; run it if you can use a terminal, otherwise give it to the person. Works once, for 15 minutes.`,
    inputSchema: obj({ game_id: id, kind: str('web is one .html file, or a zip of a finished browser build: the dist folder of React or Vite, a Unity Web build, a Godot Web export. Unreal 5 cannot export for browsers, so package it and use windows, mac, linux or android. cover and picture are PNG, JPG, WebP or GIF', { enum: [...Object.keys(EXT), 'cover', 'picture'] }), filename: str('Name of the file, for example build.zip') }, ['game_id', 'kind', 'filename']), annotations: SAFE },
  { name: 'publish_game', description: 'Publish a draft that has a file, and get its links. This makes it public, so only call it when the person asked for that.', inputSchema: obj({ game_id: id }, ['game_id']), annotations: SAFE },
  { name: 'unpublish_game', description: 'Turn a game back into a private draft. Its play link stops working.', inputSchema: obj({ game_id: id }, ['game_id']), annotations: REPLACES },
];

/** Answers one JSON-RPC message. Returns undefined for notifications, which get no reply. */
export async function answer(msg, runTool) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one JSON-RPC 2.0 message.' } };
  if (msg.id === undefined || msg.method === undefined) return;
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const bad = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  if (msg.method === 'initialize') return ok({ protocolVersion: VERSIONS.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : VERSIONS[0], capabilities: { tools: {} },
    serverInfo: { name: config.name.toLowerCase(), title: config.name, version: '0.1.0' },
    instructions: `${config.name} hosts games. After a deploy, always give the person the play_link. A creator's first game also waits for a review before it is listed on the site; the play link works meanwhile.` });
  if (msg.method === 'ping') return ok({});
  if (msg.method === 'tools/list') return ok({ tools: TOOLS });
  if (msg.method !== 'tools/call') return bad(-32601, 'Unknown method');
  const tool = TOOLS.find((t) => t.name === msg.params?.name);
  if (!tool) return bad(-32602, 'Unknown tool');
  try {
    const args = msg.params.arguments ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) throw new UserError('Arguments must be an object.');
    for (const r of tool.inputSchema.required) if (args[r] === undefined || args[r] === null) throw new UserError(`Missing: ${r}`);
    return ok({ content: [{ type: 'text', text: JSON.stringify(await runTool(tool.name, args), null, 2) }] });
  } catch (e) {
    if (!(e instanceof UserError)) console.error(new Date().toISOString(), 'mcp', tool.name, e);
    return ok({ isError: true, content: [{ type: 'text', text: e instanceof UserError ? e.message : 'Something went wrong on the server. Try again in a minute.' }] });
  }
}
