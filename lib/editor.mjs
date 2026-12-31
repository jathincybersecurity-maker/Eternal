/* The creator's pages: start a game, edit it, and the list of games. */
import { config } from './config.mjs';
import { EXT } from './uploads.mjs';
import { ENGINES, WAYS } from './builds.mjs';
import { html, GENRES, KINDS, SHAPES, STATUS, badge, copy, date, err, face, field, inkOn, media, paint, playLink, size, stars } from './views.mjs';

const cmd = (s) => html`<code>${s}</code>`;
/** What to do in each tool to get files a browser, or a player, can use. */
const GUIDE = {
  html: { title: 'If you made it with code', first: 'web', steps: [html`Name the page that starts the game ${cmd('index.html')}.`, 'Drop the folder here, or a single .html file if everything is in one page.', html`If you use React, Vue, Vite or another build tool, run ${cmd('npm run build')} first and drop the folder it makes, such as ${cmd('dist')} or ${cmd('build')}.`], note: html`Python, C++, Rust and other languages work too, if you build them for the web. If not, add a download below.` },
  react: { first: 'web', steps: [html`In your project folder, run ${cmd('npm run build')}.`, html`Drop the folder it makes: ${cmd('dist')} for Vite, ${cmd('build')} for Create React App. For Next.js, set ${cmd("output: 'export'")} first and drop ${cmd('out')}.`] },
  unity: { first: 'web', steps: ['Open Build Profiles (Build Settings in older versions) and choose Web, called WebGL in older versions.', 'Press Build, then drop the folder Unity makes. Gzip, Brotli and uncompressed builds all work.'] },
  unreal: { first: 'windows', steps: ['Open Platforms, choose Windows or another system, then Package Project.', 'Zip the packaged folder and add it below. Players download it and play.'], note: 'Unreal 5 has no built-in browser export. If you have an HTML5 build from Unreal 4, add it under Browser.' },
  godot: { first: 'web', steps: ['Open Project, then Export, and add Web.', html`Export the page as ${cmd('index.html')}, then drop the folder.`] },
  other: { title: 'If you made it with a game engine', first: 'web', steps: ['To let people play in the browser, export your game for Web or HTML5 and drop the folder it makes.', 'To let people download it, build it for Windows, Mac, Linux or Android, zip the folder and add it under Downloads.'],
    note: 'Unity and Godot can do both. Unreal 5 has no built-in browser export, so add it as a download.' },
};

export const newGame = ({ v = {}, error }) => html`<div class="start"><h1>Upload a game</h1>${err(error)}
  <form method="post" action="/dashboard/new" class="stack">
    ${field('title', 'What is it called?', { value: v.title, max: 60, required: 1, hint: 'You can change this later.' })}
    <fieldset class="tiles"><legend>How did you make it?</legend><div>${Object.entries(WAYS).map(([k, w]) => html`<label><input type="radio" name="engine" value="${k}" ${w.keys.includes(v.engine) ? html`checked` : ''} required><span><strong>${w.title}</strong><small>${w.text}</small></span></label>`)}</div></fieldset>
    <button class="btn">Continue</button></form>
  <p class="quiet">Nobody can see your game until you publish it.</p></div>`;

const uploadTo = (g, kind) => `/api/games/${g.id}/${kind === 'cover' || kind === 'shot' ? kind : `files/${kind}`}`;
const IMAGES = 'image/png,image/jpeg,image/webp,image/gif';
const state = html`<div class="sending" hidden><progress max="100" value="0" aria-label="Upload progress"></progress><button class="text" type="button" data-stop>Cancel</button></div><p class="say" role="status"></p>`;
const picker = (g, kind, accept, text, sr) => html`<div class="up" data-upload="${uploadTo(g, kind)}" data-max="${kind === 'cover' || kind === 'shot' ? config.maxImage : config.maxUpload}"><label class="btn quiet-btn">${text}${sr ? html`<span class="sr"> ${sr}</span>` : ''}<input class="sr" type="file" accept="${accept}"></label>${state}</div>`;
const remove = (g, f, label) => html`<form method="post" action="/dashboard/${g.id}/files/${f.id}/delete"><button class="text">Remove<span class="sr"> ${label} file</span></button></form>`;

export function editor({ g, tags, files, shots, error, user }) {
  const engine = GUIDE[g.engine] ? g.engine : 'html', guide = GUIDE[engine];
  const web = files.find((f) => f.kind === 'web'), trusted = user.trusted || user.is_admin, out = ['live', 'pending'].includes(g.status);
  const sel = (name, label, opts, val, hint) => html`<div class="field"><label for="f-${name}">${label}</label>${hint ? html`<p class="hint">${hint}</p>` : ''}<select id="f-${name}" name="${name}">${Object.entries(opts).map(([k, v]) => html`<option value="${k}" ${val === k ? html`selected` : ''}>${v}</option>`)}</select></div>`;
  const check = (done, text, href, optional) => html`<li class="${done ? 'done' : ''}"><a href="${href}">${text}</a> <span class="quiet">${done ? 'Done' : optional ? 'Recommended' : 'Needed'}</span></li>`;
  const downloads = html`<ul class="files">${Object.entries(KINDS).filter(([k]) => k !== 'web').map(([k, label]) => { const f = files.find((x) => x.kind === k); return html`<li><div><strong>${label}</strong><span class="quiet">${f ? html`${f.name}, ${size(f.size)}, added ${date(f.created_at)}` : EXT[k].join(', ')}</span></div>${picker(g, k, EXT[k].join(','), f ? 'Replace' : 'Add file', `for ${label}`)}${f ? remove(g, f, label) : ''}</li>`; })}</ul>`;
  const browser = html`<div class="dropzone ${web ? 'has' : ''}" data-upload="${uploadTo(g, 'web')}" data-max="${config.maxWeb}" data-drop>
      ${web ? html`<p class="got"><strong>${web.count > 1 ? `${web.count.toLocaleString('en')} files, ` : ''}${size(web.size)}</strong><span>${ENGINES[g.engine] ? `${ENGINES[g.engine]} game. ` : ''}Uploaded ${date(web.created_at)} from ${web.name}</span></p>`
      : html`<p class="ask"><strong>Drop your game here</strong><span>A folder, a .zip or one .html file, up to ${size(config.maxWeb)}</span></p>`}
      <div class="acts"><label class="btn ${web ? 'quiet-btn' : ''}">${web ? 'Replace with a file' : 'Choose a file'}<input class="sr" type="file" accept="${EXT.web.join(',')}"></label>
        <label class="btn quiet-btn" data-folder hidden>${web ? 'Replace with a folder' : 'Choose a folder'}<input class="sr" type="file" webkitdirectory></label></div>${state}</div>
      ${web ? html`<div class="acts"><a class="btn quiet-btn" href="/g/${g.slug}">Test it</a>${remove(g, web, 'browser')}</div>` : ''}`;
  const webPart = html`<h3>Play in the browser</h3>${browser}`, downPart = html`<h3>Downloads</h3><p class="hint">Up to ${size(config.maxUpload)} each. Zip a folder before adding it.</p>${downloads}`;
  return html`<div class="row"><h1>${g.title}</h1><a href="/g/${g.slug}">${g.status === 'live' ? 'View page' : 'Preview page'}</a></div>
  ${g.mod_note ? html`<p class="banner"><strong>Note from the reviewer.</strong> ${g.mod_note}</p>` : ''}${err(error)}
  <div class="editor"><div class="steps">
    <section id="files" data-live="files"><h2>Game files</h2>
      <div class="guide"><h3>${guide.title || `From ${ENGINES[engine]}`}</h3><ol>${guide.steps.map((s) => html`<li>${s}</li>`)}</ol>${guide.note ? html`<p>${guide.note}</p>` : ''}</div>
      ${guide.first === 'web' ? html`${webPart}${downPart}` : html`${downPart}${webPart}`}</section>
    <section id="look" data-live="look"><h2>Pictures</h2>
      <div class="pics"><div class="coverpick">${g.cover ? html`<img src="${media(g.cover)}" alt="Current cover">` : html`<span class="blank">No cover</span>`}</div><div><h3>Cover</h3><p class="hint">630 by 500 pixels works best. PNG, JPG, WebP or GIF, up to ${size(config.maxImage)}.</p>${picker(g, 'cover', IMAGES, g.cover ? 'Replace cover' : 'Choose cover')}</div></div>
      <h3>From the game</h3><p class="hint">Up to 8 pictures, shown on the game page.</p>${shots.length ? html`<ul class="shots">${shots.map((s, i) => html`<li><img src="${media(s.file)}" alt="Picture ${i + 1}"><form method="post" action="/dashboard/${g.id}/shots/${s.id}/delete"><button class="text">Remove<span class="sr"> picture ${i + 1}</span></button></form></li>`)}</ul>` : ''}${shots.length < 8 ? picker(g, 'shot', IMAGES, 'Add a picture') : ''}</section>
    <section id="details"><h2>Details</h2><form method="post" action="/dashboard/${g.id}" class="stack" data-details>
      ${field('title', 'Title', { value: g.title, max: 60, required: 1 })}${field('tagline', 'One-line summary', { value: g.tagline, max: 120, hint: 'Shown under the title everywhere.' })}
      <div class="field"><label for="d">Description</label><textarea id="d" name="description" rows="6" maxlength="8000">${g.description}</textarea></div>
      <div class="field"><label for="k">How to play</label><textarea id="k" name="controls" rows="3" maxlength="600">${g.controls}</textarea></div>
      <div class="pair">${sel('genre', 'Genre', GENRES, g.genre)}${sel('engine', 'Made with', ENGINES, engine)}</div>
      ${field('tags', 'Tags', { value: tags, max: 200, hint: 'Up to 8, separated by commas.' })}
      <div class="pair">${sel('shape', 'Screen shape', SHAPES, g.shape)}<div class="field"><label for="col">Tile colour</label><input id="col" type="color" name="colour" value="${g.colour}"></div></div>
      <div><label class="check"><input type="checkbox" name="touch" value="1" ${g.touch ? html`checked` : ''}> Works with touch on a phone</label>
      <label class="check"><input type="checkbox" name="threads" value="1" ${g.threads ? html`checked` : ''}> Needs threads (SharedArrayBuffer)</label><p class="hint">Only tick this if the game asks for it. We usually find it by ourselves.</p></div>
      <div class="save"><button class="btn">Save details</button><p role="status" data-dirty hidden>Not saved yet</p></div></form></section></div>
  <aside class="side"><div class="preview" style="${paint(g)}" data-preview><span class="cover" data-live="face">${face(g, true)}</span><p class="title" data-p="title">${g.title}</p>
      <p class="quiet" data-p="tagline">${g.tagline}</p></div>
    <div data-live="publish" class="publish">${badge(g.status)}
      ${out ? '' : html`<ul class="todo">${check(files.length, 'Game file', '#files')}${check(g.cover, 'Cover', '#look', 1)}${check(g.tagline && g.description, 'Summary and description', '#details', 1)}</ul>`}
      ${web && out ? html`<p>Anyone with this link can play right away${g.status === 'pending' ? '. The game joins the Play section after review' : ''}.</p>${copy(playLink(g), 'Play link')}` : g.status === 'pending' ? html`<p>The game joins the Play section after review.</p>` : ''}
      ${out ? html`<form method="post" action="/dashboard/${g.id}/hide"><button class="btn quiet-btn">${g.status === 'live' ? 'Unpublish' : 'Take back to draft'}</button></form>`
      : g.status === 'removed' ? html`<p>A reviewer took this game down.</p>`
      : html`<form method="post" action="/dashboard/${g.id}/publish"><button class="btn" ${files.length ? '' : html`disabled`}>Publish</button></form><p class="hint">${trusted ? 'It goes live right away.' : web ? 'You get a play link right away. A person checks your first game before it is listed.' : 'A person checks your first game before it is listed.'} By publishing you agree to the <a href="/rules">upload rules</a>.</p>`}</div>
    <details><summary>Delete this game</summary><p>This deletes the page, files, ratings and comments. It cannot be undone.</p><form method="post" action="/dashboard/${g.id}/delete"><button class="btn danger">Delete ${g.title} forever</button></form></details></aside></div>`;
}

export const dashboard = ({ games, used }) => html`<div class="row"><h1>My games</h1>${games.length ? html`<a class="btn" href="/upload">Upload a game</a>` : ''}</div>
  ${games.length ? html`<table class="mine" role="table"><thead><tr role="row"><th role="columnheader">Game</th><th role="columnheader">Status</th><th role="columnheader" class="n">Views</th><th role="columnheader" class="n">Plays</th><th role="columnheader" class="n">Downloads</th><th role="columnheader" class="n">Rating</th><th role="columnheader"><span class="sr">Link</span></th></tr></thead><tbody>${games.map((g) => html`<tr role="row">
    <th scope="row" role="rowheader"><span class="mini" style="${paint(g)}">${g.cover ? html`<img src="${media(g.cover)}" alt="">` : ''}</span><a href="/dashboard/${g.id}">${g.title}</a></th><td role="cell">${badge(g.status)}</td>
    <td role="cell" class="n" data-label="Views">${g.views.toLocaleString('en')}</td><td role="cell" class="n" data-label="Plays">${g.plays.toLocaleString('en')}</td><td role="cell" class="n" data-label="Downloads">${g.downloads.toLocaleString('en')}</td><td role="cell" class="n" data-label="Rating">${g.votes ? stars(g.avg, g.votes) : 'No ratings'}</td>
    <td role="cell" class="n">${g.web && ['live', 'pending'].includes(g.status) ? html`<button class="btn quiet-btn" type="button" data-copy="${playLink(g)}">Copy play link<span class="sr"> for ${g.title}</span></button>` : html`<a href="/dashboard/${g.id}">${g.status === 'draft' ? 'Finish draft' : 'Edit'}</a>`}</td></tr>`)}</tbody></table>
  <p class="quiet">Each visitor counts once a day. You are using ${size(used)} of ${size(config.userQuota)}.</p>`
  : html`<div class="empty"><h2>You have no games yet</h2><p>Upload a game made with code or with any game engine. It stays private until you publish it.</p><a class="btn" href="/upload">Upload a game</a></div>`}`;
