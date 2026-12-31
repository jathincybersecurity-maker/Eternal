/* Works out what kind of browser game was uploaded and where it starts. No file is ever run here. */
import { UserError } from './uploads.mjs';

export const ENGINES = { html: 'HTML, JavaScript or other code', react: 'React', unity: 'Unity', unreal: 'Unreal Engine', godot: 'Godot', other: 'Another engine' };
/** The two ways to make a game. Creators choose one of these; the exact engine is found from the files. */
export const WAYS = {
  html: { title: 'Made with code', text: 'HTML, JavaScript, React, Vue, TypeScript or any other code that runs in a browser.', keys: ['html', 'react'] },
  other: { title: 'Made with a game engine', text: 'Unity, Unreal Engine, Godot, GameMaker, Construct or any other engine.', keys: ['unity', 'unreal', 'godot', 'other'] },
};
const depth = (n) => n.split('/').length;
const folder = (n) => n.slice(0, n.lastIndexOf('/') + 1);
export const skip = (n) => /(^|\/)(__MACOSX|\.git|node_modules)\//.test(n) || /(^|\/)(\.DS_Store|Thumbs\.db)$/i.test(n);

/** A page that still points at code a browser cannot run without a build step. */
const isSource = (text, name, names) => /%PUBLIC_URL%/.test(text) || /<script[^>]+src=["'][^"']+\.(jsx|tsx?)["']/i.test(text)
  || (names.includes(folder(name) + 'package.json') && /<script[^>]+src=["']\.?\/?src\//i.test(text));
const SOURCE = 'This is the project source, not the finished game. Run "npm run build", then upload the folder it makes (dist, build or out).';

export async function findStart(names, read) {
  const pages = names.filter((n) => /\.html?$/i.test(n)).sort((a, b) => depth(a) - depth(b));
  let source = false;
  for (const n of pages.filter((p) => /(^|\/)index\.html$/i.test(p)).slice(0, 12)) {
    if (!isSource(await read(n), n, names)) return n;
    source = true; // keep looking: the same zip may also hold the built version
  }
  if (source) throw new UserError(SOURCE);
  const top = pages.filter((p) => depth(p) === depth(pages[0]));
  if (top.length === 1) return top[0]; // Unreal, for one, names the page after the game
  if (top.length) throw new UserError(`There are ${top.length} pages here (${top.slice(0, 3).map((p) => p.split('/').pop()).join(', ')}). Rename the one that starts the game to index.html.`);
  const has = (re) => names.some((n) => re.test(n));
  if (has(/\.uproject$/i)) throw new UserError('This is an Unreal project, not a packaged game. Package it in Unreal first, then upload that folder as a zip for Windows, Mac, Linux or Android.');
  if (has(/(^|\/)ProjectSettings\/ProjectVersion\.txt$/)) throw new UserError('This is a Unity project, not a build. In Unity, build for Web and upload the folder it makes.');
  if (has(/(^|\/)project\.godot$/)) throw new UserError('This is a Godot project, not an export. In Godot, export for Web and upload the files it makes.');
  if (has(/(^|\/)package\.json$/)) throw new UserError(SOURCE);
  if (has(/\.exe$/i)) throw new UserError('This looks like a Windows game. Upload it under Windows instead of Browser.');
  if (has(/\.app\/Contents\//)) throw new UserError('This looks like a Mac game. Upload it under Mac instead of Browser.');
  throw new UserError('There is no web page in here. A browser game needs an index.html file that starts it.');
}

export function inspect(names, page) {
  const has = (re) => names.some((n) => re.test(n));
  const engine = has(/\.loader\.js$|UnityLoader\.js$|\.unityweb$/) ? 'unity' : has(/\.pck$/) || /GODOT_|Godot Engine/.test(page) ? 'godot'
    : has(/HTML5-(Shipping|Development|Test)|UE4Game/i) || /UE4_|Unreal ?Engine/i.test(page) ? 'unreal' : /<div id=["'](root|__next)["']/.test(page) ? 'react' : 'html';
  // Threads need the game to have an address of its own, which a shared games address cannot give.
  if (has(/\.worker\.js(\.(gz|br))?$/) && !['react', 'html'].includes(engine) || /GODOT_THREADS_ENABLED\s*=\s*true/.test(page))
    throw new UserError(`This build uses threads, which browsers do not allow here. ${engine === 'godot' ? 'In Godot, turn off Thread Support in the Web export' : engine === 'unity' ? 'In Unity, turn off Native C/C++ Multithreading in the Web player settings' : 'Export it again without threads'}, then upload it again.`);
  return { engine, count: names.length };
}
