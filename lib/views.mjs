import { config } from './config.mjs';
import { ENGINES, WAYS } from './builds.mjs';

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(esc).join('')
  : v === null || v === undefined || v === false ? ''
  : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Every value put into a page is escaped unless it came from this function. */
export const html = (s, ...v) => new Safe(s.reduce((a, p, i) => a + esc(v[i - 1]) + p));

export const GENRES = { action: 'Action', adventure: 'Adventure', arcade: 'Arcade', puzzle: 'Puzzle', rpg: 'Role-playing',
  strategy: 'Strategy', racing: 'Racing', sports: 'Sports', story: 'Story', other: 'Something else' };
export const KINDS = { web: 'Browser', windows: 'Windows', mac: 'Mac', linux: 'Linux', android: 'Android' };
export const SHAPES = { wide: 'Wide (16:9)', square: 'Square', tall: 'Tall (9:16)' };
export const STATUS = { draft: 'Draft', pending: 'Waiting for review', live: 'Live', removed: 'Taken down' };
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const size = (n) => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 && n % 1e6 ? 1 : 0)} MB` : `${+(n / 1e9).toFixed(1)} GB`;
export const date = (t) => html`<time datetime="${new Date(t).toISOString()}">${new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</time>`;
export const media = (f) => `/media/${f}`;
const paras = (t) => t.split(/\n{2,}/).filter(Boolean).map((p) => html`<p>${p.split('\n').map((l, i) => html`${i ? html`<br>` : ''}${l}`)}</p>`);
/** Dark or white text for a box colour, whichever is easier to read. */
export const inkOn = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
  return .2126 * r + .7152 * g + .0722 * b > .18 ? '#0c2328' : '#ffffff';
};
export const paint = (g) => `--box:${g.colour};--box-ink:${inkOn(g.colour)}`;

const NOTES = {
  saved: 'Changes saved.', published: 'Published. Your game is live.', pending: 'Your play link works now. The game is listed on the site once it is approved.',
  hidden: 'Unpublished. Only you can see it now.', deleted: 'Game deleted.', commented: 'Comment posted.', uncommented: 'Comment deleted.',
  rated: 'Rating saved.', reported: 'Report sent. Thank you.', password: 'Password changed. Other devices were signed out and AI tool keys were removed.', unkeyed: 'Key removed. That tool can no longer use your account.',
  approved: 'Approved. The game is live.', taken: 'Game taken down.', dismissed: 'Report closed.', suspended: 'Creator suspended.', restored: 'Creator restored.', created: 'Draft created. Now add a cover and your game file.',
};

export function page({ title, user, body, note, q = '', path = '', wide }) {
  const nav = (href, text) => html`<a href="${href}" ${path === href ? html`aria-current="page"` : ''}>${text}</a>`;
  const making = /^\/(upload|dashboard|connect|rules)/.test(path), playing = /^\/($|games|g\/|u\/|following)/.test(path);
  return '<!doctype html>' + html`<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title ? `${title} – ${config.name}` : `${config.name}: free indie games`}</title>
<link rel="icon" href="/static/icon.svg"><link rel="preload" href="/static/fonts/lilita-one-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/style.css"><script src="/static/app.js" defer></script></head>
<body><a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap">
  <a class="logo" href="/"><svg viewBox="0 0 32 32" aria-hidden="true"><path class="side" d="M6 2h20v7l-2 2v7l4 3v3h-2v7H6v-7H4v-3l4-3v-7L6 9z"/><path class="crt" d="M10.5 11h11v7h-11z"/><path class="sign" d="M8.5 4h15v3.5h-15z"/><path class="ball" d="M12 20.5h2.5v2.5H12zM17.5 20.5H20v2.5h-2.5z"/></svg>${config.name}</a>
  <nav class="switch" aria-label="Sections"><a href="/" ${playing ? html`aria-current="true"` : ''}>Play</a><a href="/upload" ${making ? html`aria-current="true"` : ''}>Upload</a></nav>
  <form class="search" action="/games" role="search"><label class="sr" for="q">Search games</label>
    <input id="q" name="q" type="search" value="${q}" placeholder="Search games or creators" maxlength="80"></form>
  <nav class="who-nav" aria-label="Account">
  ${user ? html`<span class="wide-only">${nav('/following', 'Following')}${user.is_admin ? nav('/admin', 'Review') : ''}</span>
    <details class="menu"><summary><span>${user.display_name}</span></summary><div><span class="small-only"><a href="/following">Following</a>${user.is_admin ? html`<a href="/admin">Review</a>` : ''}</span><a href="/u/${user.username}">Public profile</a><a href="/dashboard">My games</a><a href="/settings">Settings</a>
    <form method="post" action="/logout"><button>Sign out</button></form></div></details>`
    : html`${nav('/login', 'Sign in')}<a class="btn" href="/signup">Sign up</a>`}</nav>
</div></header>
${NOTES[note] ? html`<p class="note" role="status">${NOTES[note]}</p>` : ''}
<main id="main" class="${wide ? 'home' : playing ? 'wrap' : 'wrap sheet'}">${making && user ? html`<nav class="tabs" aria-label="Upload">${nav('/upload', 'New game')}${nav('/dashboard', 'My games')}${nav('/connect', 'Connect AI tools')}</nav>` : ''}${body}</main>
<footer class="wrap"><p>${config.name} hosts games for free. Creators keep all rights to their work.</p><nav aria-label="Footer"><a href="/connect">Connect AI tools</a><a href="/rules">Upload rules</a><a href="/games">All games</a></nav></footer>
</body></html>`;
}

export const stars = (avg, n) => n ? html`<span class="score"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m10 1.8 2.5 5.2 5.7.8-4.1 4 1 5.7L10 14.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg><span class="sr">Rated </span>${avg.toFixed(1)}<span class="sr"> out of 5</span> <span class="quiet">(${n})</span></span>` : '';
export const face = (g, eager) => g.cover ? html`<img src="${media(g.cover)}" alt="" ${eager ? '' : html`loading="lazy"`}>` : html`<b>${g.title}</b>`;

const plays = (g) => { const k = (g.kinds || '').split(','); return Object.entries(KINDS).filter(([x]) => k.includes(x)).map(([, v]) => v).join(', '); };
const cover = (g, eager) => html`<span class="cover" data-g="/g/${g.slug}">${face(g, eager)}</span>`;
export const card = (g) => html`<li class="game" style="${paint(g)}">${cover(g)}
  <h3><a href="/g/${g.slug}">${g.title}</a></h3><p class="line">${g.tagline}</p>
  <p class="meta"><a href="/u/${g.username}">${g.display_name}</a>${stars(g.avg, g.votes)}</p><p class="on">${plays(g)}${g.sample ? html` <span class="chip">Sample</span>` : ''}</p></li>`;
const floor = (games) => html`<ul class="floor">${games.map((g) => card(g))}</ul>`;
/** A picture tile. `n` is how many squares wide and tall it is. */
const tile = (g, n = 1) => html`<li class="s${n}"><a class="tile" href="/g/${g.slug}" style="${paint(g)}">${cover(g, n > 1)}${g.cover ? html`<span class="name">${g.title}</span>` : ''}${(g.kinds || '').split(',').includes('web') ? '' : html`<span class="dl"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9M6 8.5l4 4 4-4M4 16.5h12"/></svg><span class="sr">Download only</span></span>`}</a></li>`;

/** The part of a page that holds a running game. The game loads only when you press play. */
const stage = (g, web) => html`<div class="stage ${g.shape}" data-stage data-src="${config.gameUrl(g, web)}" data-hit="/api/games/${g.id}/play">
  <div class="slot"></div><p class="wait" role="status" hidden>Loading ${g.title}, ${size(web.size)}</p><button class="lid" type="button" data-play>${face(g, true)}<span class="go"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.5v15l13-7.5z"/></svg>Play ${g.title}</span></button></div>`;

const dice = html`<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="4" y="4" width="40" height="40" rx="10"/><circle cx="15" cy="15" r="4"/><circle cx="33" cy="15" r="4"/><circle cx="24" cy="24" r="4"/><circle cx="15" cy="33" r="4"/><circle cx="33" cy="33" r="4"/></svg>`;
/** The Play section: nothing but games. A small catalogue gets big tiles, a large one gets a dense wall. */
export function home({ games, total, genres }) {
  if (!games.length) return html`<div class="empty first"><h1>No games yet</h1><p>The first game uploaded shows up here.</p><a class="btn" href="/upload">Upload a game</a></div>`;
  const few = games.length <= 7;
  const span = (i) => few ? (i ? 2 : 4) : i === 0 ? 3 : i < 3 || i % 9 === 0 ? 2 : 1;
  return html`<h1 class="sr">Play free games</h1>
  <div class="wall ${few ? 'few' : 'many'}"><ul>${games.map((g, i) => tile(g, span(i)))}${games.length > 1 ? html`<li class="s${few ? 2 : 1}"><a class="tile lucky" href="/random">${dice}<b>Surprise me</b></a></li>` : ''}</ul></div>
  <nav class="tabs kinds" aria-label="Kinds of games"><a href="/games">All ${plural(total, 'game')}</a><a href="/games?sort=new">Newest</a>${genres.map((x) => html`<a href="/games?genre=${x.genre}">${GENRES[x.genre]}</a>`)}</nav>`;
}

/** The front of the Upload section for people who are not signed in yet. */
export const upload = () => html`<div class="make"><h1>Upload your game</h1><p class="lead">Hosting is free. How did you make it?</p>
  <ul>${Object.entries(WAYS).map(([k, w]) => html`<li><a href="/signup?next=/upload?engine=${k}"><strong>${w.title}</strong><span>${w.text}</span><b class="btn">Upload</b></a></li>`)}</ul>
  <p>Already have an account? <a href="/login?next=/upload">Sign in</a></p>
  <h2>What happens next</h2><ol><li>Make an account and name your game.</li><li>Drop in your files and add a cover picture.</li><li>Publish. You get a link that opens the game right away, and it joins the Play section after a first check.</li></ol>
  <p>Working with an AI tool? <a href="/connect">Connect it</a> and it can upload for you.</p></div>`;

const link = (f, change) => '/games?' + new URLSearchParams(Object.entries({ ...f, page: '', ...change }).filter(([, v]) => v));
export function browse({ games, total, f, pages, tags, genres }) {
  const opt = (key, val, text) => html`<option value="${val}" ${f[key] === val ? html`selected` : ''}>${text}</option>`;
  const on = [['q', f.q && `“${f.q}”`], ['genre', GENRES[f.genre]], ['on', KINDS[f.on]], ['made', ENGINES[f.made]], ['tag', f.tag && `Tag: ${f.tag}`]].filter((x) => x[1]);
  return html`<h1>${f.genre ? `${GENRES[f.genre]} games` : f.q ? `Results for “${f.q}”` : 'All games'}</h1>
  <nav class="tabs" aria-label="Genres"><a href="${link(f, { genre: '' })}" ${f.genre ? '' : html`aria-current="true"`}>All</a>${genres.map((x) => html`<a href="${link(f, { genre: x.genre })}" ${f.genre === x.genre ? html`aria-current="true"` : ''}>${GENRES[x.genre]}</a>`)}</nav>
  <form class="filters" action="/games" data-auto>
    <input type="hidden" name="q" value="${f.q}"><input type="hidden" name="tag" value="${f.tag}"><input type="hidden" name="genre" value="${f.genre}">
    <label>Plays on <select name="on">${opt('on', '', 'Anything')}${Object.entries(KINDS).map(([k, v]) => opt('on', k, v))}</select></label>
    <label>Made with <select name="made">${opt('made', '', 'Anything')}${Object.values(WAYS).map((w) => html`<optgroup label="${w.title}">${w.keys.map((k) => opt('made', k, ENGINES[k]))}</optgroup>`)}</select></label>
    <label>Sort by <select name="sort">${opt('sort', '', 'Popular this week')}${opt('sort', 'new', 'Newest')}${opt('sort', 'rated', 'Best rated')}</select></label>
    <button class="btn quiet-btn">Apply</button></form>
  <p class="found"><strong>${plural(total, 'game')}</strong>${on.map(([k, v]) => html`<a class="chip x" href="${link(f, { [k]: '' })}">${v}<span class="sr">, remove filter</span></a>`)}${on.length > 1 ? html`<a href="/games">Clear all</a>` : ''}</p>
  ${games.length ? floor(games) : html`<div class="empty"><h2>No games match</h2><p>Try fewer filters or a shorter search.</p><a class="btn" href="/games">Show all games</a></div>`}
  ${pages > 1 ? html`<nav class="pages" aria-label="Pages">${f.page > 1 ? html`<a href="${link(f, { page: f.page - 1 })}">Previous</a>` : ''}<span>Page ${f.page} of ${pages}</span>${f.page < pages ? html`<a href="${link(f, { page: f.page + 1 })}">Next</a>` : ''}</nav>` : ''}
  ${tags.length ? html`<section class="tagbar"><h2>Tags</h2><p>${tags.map((t) => html`<a class="chip" href="/games?tag=${encodeURIComponent(t.tag)}">${t.tag}</a>`)}</p></section>` : ''}`;
}

export function game({ g, user, files, shots, tags, comments, mine, follows, plays: played, others, error, draft }) {
  const web = files.find((f) => f.kind === 'web');
  const downloads = files.filter((f) => f.kind !== 'web');
  const owner = user && user.id === g.owner_id;
  const signIn = html`<a href="/login?next=${encodeURIComponent('/g/' + g.slug)}">Sign in</a>`;
  return html`${g.status !== 'live' ? html`<p class="banner"><strong>${STATUS[g.status]}.</strong> Only you${user?.is_admin && !owner ? ' and other reviewers' : ''} can see this page. ${g.mod_note}</p>` : ''}
  <div class="play ${others.length ? '' : 'alone'}" style="${paint(g)}">
    <div class="box ${web ? g.shape : 'wide'}">
    ${web ? stage(g, web) : html`<div class="stage wide still">${g.cover ? face(g, true) : html`<b>Download to play</b>`}</div>`}
    <div class="bar"><div><h1>${g.title}</h1><p>by <a href="/u/${g.username}">${g.display_name}</a></p></div>
      <div class="acts">${web && g.status === 'live' ? html`<button class="btn quiet-btn" type="button" data-copy="${playLink(g)}">Copy play link</button>` : ''}${web ? html`<button class="btn quiet-btn" type="button" data-full disabled>Full screen</button>` : downloads.length ? html`<a class="btn" href="#download">See downloads</a>` : ''}</div></div></div>
    ${others.length ? html`<nav class="rail" aria-label="More games"><ul>${others.slice(0, 4).map((x) => tile(x))}</ul></nav>` : ''}
  </div>
  <div class="cols"><article>
    <p class="lead">${g.tagline}</p>${web ? html`<p class="quiet">${g.touch ? 'Works on phones and computers' : 'Made for a computer with a keyboard or mouse'}, ${size(web.size)} to load.</p>` : ''}
    <div class="prose">${paras(g.description)}${g.controls ? html`<h2>How to play</h2>${paras(g.controls)}` : ''}</div>
    ${downloads.length ? html`<h2 id="download">Download</h2><ul class="files">${downloads.map((f) => html`<li><div><strong>${KINDS[f.kind]}</strong><span class="quiet">${f.name}, ${size(f.size)}</span></div><a class="btn" href="/download/${f.id}">Download for ${KINDS[f.kind]}</a>
      <details><summary>Check this file</summary><p>SHA-256: <code>${f.sha256}</code></p></details></li>`)}</ul><p class="quiet">Downloads are made by the creator and are not virus-checked. Only open files from people you trust.</p>` : ''}
    ${shots.length ? html`<h2>Pictures</h2><ul class="shots">${shots.map((s, i) => html`<li><a href="${media(s.file)}"><img src="${media(s.file)}" alt="${g.title}, picture ${i + 1}" loading="lazy"></a></li>`)}</ul>` : ''}
    <section id="comments"><h2>${comments.length ? plural(comments.length, 'comment') : 'Comments'}</h2>
      ${error ? html`<p class="err" role="alert">${error}</p>` : ''}
      ${user ? html`<form method="post" action="/g/${g.slug}/comment" class="stack"><label for="c">Your comment</label><textarea id="c" name="body" rows="3" maxlength="2000" required>${draft}</textarea><button class="btn">Post comment</button></form>` : html`<p>${signIn} to comment.</p>`}
      <ul class="talk">${comments.map((c) => html`<li><p><a href="/u/${c.username}">${c.display_name}</a>${c.user_id === g.owner_id ? html` <span class="chip">Creator</span>` : ''} <span class="quiet">${date(c.created_at)}</span></p>${paras(c.body)}
        ${user && (user.id === c.user_id || owner || user.is_admin) ? html`<form method="post" action="/comments/${c.id}/delete"><button class="text">Delete<span class="sr"> comment by ${c.display_name}</span></button></form>` : ''}</li>`)}</ul></section>
  </article>
  <aside><div class="maker"><p>Made by</p><a class="who" href="/u/${g.username}">${g.display_name}</a>
      ${owner ? html`<a class="btn" href="/dashboard/${g.id}">Edit game</a>` : user ? html`<form method="post" action="/u/${g.username}/follow"><input type="hidden" name="back" value="/g/${g.slug}"><button class="btn quiet-btn">${follows ? 'Unfollow' : 'Follow'}</button></form>` : ''}</div>
    <dl><div><dt>Rating</dt><dd>${g.votes ? stars(g.avg, g.votes) : 'Not rated yet'}</dd></div><div><dt>Plays</dt><dd>${played.toLocaleString('en')}</dd></div>
      <div><dt>Genre</dt><dd><a href="/games?genre=${g.genre}">${GENRES[g.genre]}</a></dd></div>${ENGINES[g.engine] ? html`<div><dt>Made with</dt><dd><a href="/games?made=${g.engine}">${ENGINES[g.engine]}</a></dd></div>` : ''}${g.published_at ? html`<div><dt>Added</dt><dd>${date(g.published_at)}</dd></div>` : ''}</dl>
    ${tags.length ? html`<p>${tags.map((t) => html`<a class="chip" href="/games?tag=${encodeURIComponent(t.tag)}">${t.tag}</a>`)}</p>` : ''}
    ${owner ? '' : user ? html`<form method="post" action="/g/${g.slug}/rate" class="rate"><fieldset><legend>Rate this game</legend><div>${[5, 4, 3, 2, 1].map((n) => html`<input type="radio" id="s${n}" name="stars" value="${n}" ${mine === n ? html`checked` : ''} required><label for="s${n}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m10 1.8 2.5 5.2 5.7.8-4.1 4 1 5.7L10 14.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg><span class="sr">${plural(n, 'star')}</span></label>`)}</div></fieldset><button class="btn quiet-btn">Save rating</button></form>
      <details class="report"><summary>Report this game</summary><form method="post" action="/g/${g.slug}/report" class="stack"><label for="r">What is wrong?</label><select id="r" name="reason"><option>It is harmful or a scam</option><option>It copies someone else's work</option><option>It has adult or hateful content</option><option>It does not work</option></select><label for="rd">Details (optional)</label><textarea id="rd" name="detail" rows="3" maxlength="1000"></textarea><button class="btn quiet-btn">Send report</button></form></details>`
      : html`<p>${signIn} to rate or report.</p>`}
  </aside></div>
  ${others.length > 4 ? html`<section><h2>More games</h2><div class="wall many"><ul>${others.slice(4).map((x) => tile(x))}</ul></div></section>` : ''}
  ${shots.length ? html`<dialog class="viewer" aria-label="Pictures from ${g.title}"><img alt=""><div><button class="btn" type="button" data-step="-1">Previous</button><p role="status"></p><button class="btn" type="button" data-step="1">Next</button><button class="btn" type="button" data-close>Close</button></div></dialog>` : ''}`;
}

export const profile = ({ who, games, followers, follows, user }) => html`<div class="profile"><div><h1>${who.display_name}</h1><p class="quiet">@${who.username}, ${plural(followers, 'follower')}, joined ${date(who.created_at)}</p>${paras(who.bio)}</div>
  ${user?.id === who.id ? html`<a class="btn quiet-btn" href="/settings">Edit profile</a>` : user ? html`<form method="post" action="/u/${who.username}/follow"><button class="btn">${follows ? 'Unfollow' : 'Follow'}</button></form>` : html`<a class="btn" href="/login?next=/u/${who.username}">Sign in to follow</a>`}</div>
  ${games.length ? floor(games) : html`<p class="empty">No published games yet.</p>`}`;

export const following = ({ games, count }) => html`<h1>Following</h1>${games.length ? floor(games) : html`<div class="empty"><h2>${count ? 'Nothing new yet' : 'You are not following anyone'}</h2><p>${count ? 'Games from creators you follow will show up here.' : 'Follow a creator from any game page and their games show up here.'}</p><a class="btn" href="/games">Find games</a></div>`}`;

export const field = (name, label, { value = '', type = 'text', hint, max, required, ...rest } = {}) => html`<div class="field"><label for="f-${name}">${label}</label>${hint ? html`<p class="hint" id="h-${name}">${hint}</p>` : ''}
  <input id="f-${name}" name="${name}" type="${type}" value="${value}" ${max ? html`maxlength="${max}"` : ''} ${rest.min ? html`minlength="${rest.min}"` : ''} ${required ? html`required` : ''} ${rest.auto ? html`autocomplete="${rest.auto}"` : ''} ${hint ? html`aria-describedby="h-${name}"` : ''}></div>`;
export const err = (e) => e ? html`<p class="err" role="alert">${e}</p>` : '';

export const signup = ({ v = {}, error, next = '' }) => html`<div class="narrow"><h1>Sign up</h1>${err(error)}<form method="post" class="stack"><input type="hidden" name="next" value="${next}">
  ${field('username', 'Username', { value: v.username, max: 24, required: 1, auto: 'username', hint: '3 to 24 letters, numbers or hyphens. This is your web address.' })}
  ${field('email', 'Email', { value: v.email, type: 'email', max: 200, required: 1, auto: 'email', hint: 'Never shown to anyone.' })}
  ${field('password', 'Password', { type: 'password', max: 200, min: 10, required: 1, auto: 'new-password', hint: 'At least 10 characters.' })}
  <button class="btn">Create account</button></form><p>Already have an account? <a href="/login">Sign in</a></p></div>`;
export const login = ({ v = {}, error, next = '' }) => html`<div class="narrow"><h1>Sign in</h1>${err(error)}<form method="post" class="stack"><input type="hidden" name="next" value="${next}">
  ${field('username', 'Username or email', { value: v.username, max: 200, required: 1, auto: 'username' })}
  ${field('password', 'Password', { type: 'password', max: 200, required: 1, auto: 'current-password' })}
  <button class="btn">Sign in</button></form><p>New here? <a href="/signup">Sign up</a></p></div>`;
export const settings = ({ user, error }) => html`<div class="narrow"><h1>Settings</h1>${err(error)}<form method="post" action="/settings" class="stack">
  ${field('display_name', 'Name shown on your games', { value: user.display_name, max: 40, required: 1 })}
  <div class="field"><label for="bio">About you</label><textarea id="bio" name="bio" rows="4" maxlength="600">${user.bio}</textarea></div><button class="btn">Save profile</button></form>
  <h2>Password</h2><form method="post" action="/settings/password" class="stack">${field('old', 'Current password', { type: 'password', required: 1, auto: 'current-password', max: 200 })}${field('password', 'New password', { type: 'password', min: 10, max: 200, required: 1, auto: 'new-password', hint: 'At least 10 characters.' })}<button class="btn quiet-btn">Change password</button></form></div>`;

export const badge = (s) => html`<span class="status ${s}">${STATUS[s]}</span>`;
export const admin = ({ pending, reports, removed, suspended }) => html`<h1>Review</h1><h2>Waiting for review (${pending.length})</h2>
  ${pending.length ? html`<ul class="queue">${pending.map((g) => html`<li><div><a href="/g/${g.slug}"><strong>${g.title}</strong></a> by <a href="/u/${g.username}">${g.display_name}</a><p>${g.tagline}</p></div>${modForm(g, true)}</li>`)}</ul>` : html`<p class="quiet">Nothing is waiting.</p>`}
  <h2>Reports (${reports.length})</h2>${reports.length ? html`<ul class="queue">${reports.map((r) => html`<li><div><a href="/g/${r.slug}"><strong>${r.title}</strong></a> ${badge(r.status)}<p>${r.reason}. ${r.detail}</p><p class="quiet">Reported by @${r.reporter}, ${date(r.created_at)}</p></div><div class="acts"><form method="post" action="/admin/reports/${r.id}/close"><button class="btn quiet-btn">Close report</button></form>${modForm({ id: r.game_id }, false)}<form method="post" action="/admin/users/${r.owner_id}/suspend"><button class="text">Suspend creator</button></form></div></li>`)}</ul>` : html`<p class="quiet">No open reports.</p>`}
  ${removed.length ? html`<h2>Taken down</h2><ul class="queue">${removed.map((g) => html`<li><div><a href="/g/${g.slug}"><strong>${g.title}</strong></a><p>${g.mod_note}</p></div><form method="post" action="/admin/games/${g.id}/approve"><button class="btn quiet-btn">Put back</button></form></li>`)}</ul>` : ''}
  ${suspended.length ? html`<h2>Suspended creators</h2><ul class="queue">${suspended.map((u) => html`<li><div><strong>${u.display_name}</strong> @${u.username}</div><form method="post" action="/admin/users/${u.id}/restore"><button class="btn quiet-btn">Restore</button></form></li>`)}</ul>` : ''}`;
const modForm = (g, approve) => html`<div class="acts">${approve ? html`<form method="post" action="/admin/games/${g.id}/approve"><button class="btn">Approve</button></form>` : ''}<form method="post" action="/admin/games/${g.id}/remove" class="inline"><label class="sr" for="n${g.id}">Reason shown to the creator</label><input id="n${g.id}" name="note" maxlength="300" placeholder="Reason shown to the creator" required><button class="btn danger">Take down</button></form></div>`;

export const playLink = (g) => `${config.origin}/play/${g.slug}${g.status === 'live' ? '' : `?k=${g.share_key}`}`;
export const copy = (value, label) => html`<div class="copy"><input readonly value="${value}" aria-label="${label}"><button class="btn quiet-btn" type="button" data-copy="${value}">Copy</button></div>`;

export const playPage = ({ g, f }) => '<!doctype html>' + html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${g.title} – ${config.name}</title><meta name="description" content="${g.tagline}"><meta property="og:title" content="${g.title}"><meta property="og:description" content="${g.tagline}">${g.cover ? html`<meta property="og:image" content="${config.origin}${media(g.cover)}">` : ''}
<link rel="icon" href="/static/icon.svg"><link rel="stylesheet" href="/static/style.css"><script src="/static/app.js" defer></script></head>
<body class="solo"><header><h1>${g.title}</h1><p>by ${g.status === 'live' ? html`<a href="/u/${g.username}">${g.display_name}</a>` : g.display_name}</p>${g.status === 'live' ? html`<a href="/g/${g.slug}">Rate or report</a>` : html`<p class="chip">Not reviewed yet. Do not type passwords here.</p>`}<button class="btn quiet-btn" type="button" data-full disabled>Full screen</button></header>
<main data-stage data-auto-play data-src="${config.gameUrl(g, f)}" data-hit="/api/games/${g.id}/play"><p class="wait" role="status" hidden>Loading ${g.title}, ${size(f.size)}</p><div class="slot"><noscript>Turn on JavaScript to play.</noscript></div></main></body></html>`;

export const connect = ({ keys, fresh }) => {
  const url = `${config.origin}/mcp`, key = fresh || 'YOUR_KEY';
  const cfg = JSON.stringify({ mcpServers: { [config.name.toLowerCase()]: { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
  const cmd = `claude mcp add --transport http ${config.name.toLowerCase()} ${url} --header "Authorization: Bearer ${key}"`;
  return html`<div class="connect"><h1>Connect AI tools</h1><p class="lead">Let your AI tool put games on ${config.name} for you. It answers with a link that opens the game.</p>
  ${fresh ? html`<section class="fresh"><h2>Your new key</h2><p><strong>Copy it now. It is shown only once.</strong> Anyone with this key can change your games, so keep it private.</p>${copy(fresh, 'Your new key')}</section>` : ''}
  <section><h2>${fresh ? 'Make another key' : 'Make a key'}</h2><form method="post" action="/connect" class="stack">${field('name', 'What is it for?', { max: 40, hint: 'For example: Claude Code on my laptop.' })}<button class="btn">Create key</button></form></section>
  <section><h2>Add it to your tool</h2>${fresh ? '' : html`<p>Make a key first. It is filled in here for you.</p>`}<h3>Claude Code</h3><p>Run this in a terminal.</p><pre><code>${cmd}</code></pre>${fresh ? html`<button class="btn quiet-btn" type="button" data-copy="${cmd}">Copy command</button>` : ''}
    <h3>Cursor and other tools with an MCP settings file</h3><p>Paste this into the file, for example <code>~/.cursor/mcp.json</code>.</p><pre><code>${cfg}</code></pre>${fresh ? html`<button class="btn quiet-btn" type="button" data-copy="${cfg}">Copy settings</button>` : ''}</section>
  <section><h2>Then ask for it</h2><p>“Make a small snake game and deploy it to ${config.name}.”</p><p>“Upload build.zip to ${config.name} as a new game and give me the play link.”</p></section>
  ${keys.length ? html`<section><h2>Your keys</h2><ul class="files">${keys.map((k) => html`<li><div><strong>${k.name}</strong><span class="quiet">Made ${date(k.created_at)}. ${k.used_at ? html`Last used ${date(k.used_at)}` : 'Never used'}</span></div><form method="post" action="/connect/${k.id}/delete"><button class="text">Remove<span class="sr"> ${k.name}</span></button></form></li>`)}</ul></section>` : ''}</div>`;
};

export const rules = () => html`<div class="prose"><h1>Upload rules</h1><p>Only upload games you made, or have permission to share. That includes the music, pictures and characters in them.</p><p>No malware, scams, hidden crypto mining, or anything that collects personal details without asking.</p><p>No adult content, and nothing that attacks people for who they are.</p><p>A person checks your first game before it goes live. Games that break these rules are taken down, and accounts that keep doing it are suspended.</p><p>You keep all rights to your game and can delete it at any time.</p></div>`;
export const message = ({ title, text }) => html`<div class="empty"><h1>${title}</h1><p>${text}</p><a class="btn" href="/games">Find a game</a></div>`;
