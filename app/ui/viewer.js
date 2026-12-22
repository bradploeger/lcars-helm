// Helm's own pages: find, what Helm knows, setup, about. Drawn from the state that main.js sends.

const $ = (id) => document.getElementById(id);
const { send, onState } = window.helm;
let state;
let query = '';
let sure = ''; // the action that waits for a second press

const PAGES = [['find', 'Find'], ['knows', 'What Helm knows'], ['setup', 'Setup'], ['about', 'About']];
const PALETTES = [['galaxy', 'Galaxy Class'], ['sovereign', 'Sovereign Class'], ['intrepid', 'Intrepid Class'], ['california', 'California Class'], ['constitution', 'Constitution-III Class'], ['defiant', 'Defiant Class'], ['redalert', 'Red alert']];
const PRIVACY = [['privacy-general', 'Ads and suggestions'], ['privacy-feedback', 'What Windows reports'], ['privacy-activityhistory', 'Activity history'], ['privacy-speechtyping', 'Typing and inking'], ['privacy-location', 'Location'], ['cortana-permissions', 'Search']];

/** el('button.pill.c1', { onclick }, 'Text', child) */
function el(what, props = {}, ...inside) {
  const [tag, ...classes] = what.split('.');
  const e = document.createElement(tag);
  e.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) if (k.includes('-')) e.setAttribute(k, v); else e[k] = v;
  e.append(...inside);
  return e;
}
const button = (text, color, onclick, props = {}) => el(`button.pill.c${color % 6}`, { onclick, title: text, ...props }, text);

/** A button for something that can't be taken back asks for a second press, in place. */
function twice(key, text, again, color, action) {
  return button(sure === key ? again : text, color, () => {
    if (sure === key) { sure = ''; action(); } else { sure = key; draw(); }
  });
}

const pages = {
  find() {
    const keys = [...'abcdefghijklmnopqrstuvwxyz0123456789'].map((c, i) =>
      el(`button.c${i % 6}`, { onclick: () => type(query + c), disabled: !state.keys.includes(c), tabIndex: -1 }, c));
    keys.push(el('button.c4.wide', { onclick: () => type(query.slice(0, -1)), disabled: !query, tabIndex: -1 }, 'Back up'));
    const found = state.found.map((e, i) => button(e.name, i, () => pick(e.id)));
    const extra = [];
    if (state.asking) {
      if (state.asked) extra.push(button(`Take ${state.asked.name} off the frame`, 4, () => send('off', state.asked.id)));
      extra.push(button('Never mind', 5, () => send('never')));
    }
    return [
      el(query ? 'div' : 'div.empty', { id: 'query' }, query || (state.loading ? 'Looking for your apps' : 'Type the start of a name')),
      el('div', { id: 'keys' }, ...keys),
      el('div', { id: 'found' }, ...extra, ...found, ...(query && !found.length ? [el('p', {}, 'Nothing has that name.')] : [])),
    ];
  },

  knows() {
    const k = state.knows;
    const list = (title, rows, none) => el('section', {}, el('h2', {}, title), ...(rows.length ? rows : [el('p', {}, none)]));
    return [
      el('section', {}, el('p', {}, 'This is everything Helm has learned. It comes only from what you press in Helm and which screen you move apps to. It is kept in one file on this PC, and Helm has no way to send it anywhere.'),
        el('div.choices', {}, button('Open the file', 3, () => send('file')),
          twice('all', 'Forget everything', 'Press again to forget everything', 4, () => send('forget')))),
      list('Your side column', k.spots.map((s) => el('div.row', {}, el('span', {}, `${s.name}: ${s.presses} ${s.presses === 1 ? 'press' : 'presses'}`), button('Take off', 1, () => send('off', s.id)))), 'Empty. What you open in Find will show up here.'),
      list('What you do next', k.next.map((n) => el('div.row', {}, el('span', {}, `${n.fromName}, then ${n.toName}: ${n.count === 1 ? 'once' : `${n.count} times`}`), button('Forget', 2, () => send('forget-next', n.from, n.to)))), 'Nothing yet. After you do the same thing twice, Helm offers it at the top.'),
      ...(k.homes.length || k.screens > 1 ? [list('Where your apps belong', k.homes.map((h) => el('div.row', {}, el('span', {}, `${h.name} opens on the ${h.screen}`), button('Forget', 4, () => send('forget-home', h.exe)))), 'Nothing yet. Move an app to another screen, and Helm opens it there from then on.')] : []),
      list('Your words', k.words.map((w) => el('div.row', {}, el('span', {}, `${w.word} means ${w.name}`), button('Forget', 3, () => send('forget-word', w.word)))), 'Nothing yet. Helm remembers what you type in Find and what you pick for it.'),
    ];
  },

  setup() {
    const choice = (title, options, current, set, note) => el('section', {}, el('h2', {}, title), ...(note ? [el('p', {}, note)] : []),
      el('div.choices', {}, ...options.map(([value, name], i) => button(name, i, () => set(value), { 'aria-pressed': String(value === current) }))));
    const shell = [];
    if (state.canReplace) {
      shell.push(el('section', {}, el('h2', {}, 'Explorer.exe'), el('p', {}, state.installed
        ? 'Helm starts in place of explorer.exe when you sign in. If Helm ever fails to start, Windows gets its own desktop back. You can also hold Shift while signing in.'
        : 'Helm can start in place of explorer.exe when you sign in, for your account only. This part is new and untested on a real PC. Expect no icons next to the clock and no notifications, and some Store apps may not open. If Helm fails to start, Windows gets its own desktop back. You can also hold Shift while signing in.'),
      el('div.choices', {}, state.installed
        ? button('Give explorer.exe its place back', 4, () => send('uninstall'))
        : twice('install', 'Replace explorer.exe', 'Press again to replace it from the next sign-in', 4, () => send('install')))));
    }
    return [
      choice('Side', [['left', 'Left'], ['right', 'Right']], state.side, (v) => send('change', { side: v })),
      choice('Colors', PALETTES, state.palette, (v) => send('change', { palette: v })),
      choice('Text', [[0, 'Normal'], [1, 'Large'], [2, 'Larger'], [3, 'Largest']], state.text, (v) => send('change', { text: v }), 'Helm also makes the text larger by itself when presses often go wrong.'),
      el('section', {}, el('h2', {}, 'What Windows itself collects'), el('p', {}, 'Helm can’t stop Windows from reporting to Microsoft. These open the Windows settings that turn parts of it down.'),
        el('div.choices', {}, ...PRIVACY.map(([page, name], i) => button(name, i, () => send('settings', page))))),
      ...shell,
      el('section', {}, el('div.choices', {}, button('Leave Helm', 5, () => send('leave')))),
    ];
  },

  about() {
    const link = (name, address, color) => button(name, color, () => send('web', address));
    return [
      el('section', {}, el('h2', {}, `LCARS Helm ${state.version}`), el('p', {}, 'A desktop that becomes yours as you use it. No two people should end up with the same one, and there is no wrong button.')),
      el('section', {}, el('h2', {}, 'Manifesto'), el('p', {}, 'Brad Ploeger builds every project by a personal manifesto on privacy, freedom, transparency and authenticity. Helm has no ads, trackers or accounts, and blocks its own access to the internet.'),
        el('div.choices', {}, link('Read the manifesto', 'bradploeger.com/manifesto/', 0))),
      el('section', {}, el('h2', {}, 'Legal'), el('p', {}, 'STAR TREK ® and related marks are trademarks of CBS Studios Inc. All rights reserved.'), el('p', {}, 'Helm is in no way affiliated with CBS Studios Inc.'), el('p', {}, 'LCARS was designed by graphic artist Michael Okuda.'), el('p', {}, 'The font is Antonio, under the SIL Open Font License.')),
    ];
  },
};

function type(text) {
  query = text.slice(0, 40).replace(/^\s+/, '');
  send('query', query);
}

function pick(id) {
  send('pick', id, query);
}

function draw() {
  const main = $('main');
  const top = main.scrollTop;
  const focus = document.activeElement?.closest('main') && document.activeElement.textContent;
  $('title').textContent = state.view === 'find' ? (state.asking ? 'What did you want?' : 'Open') : PAGES.find(([p]) => p === state.view)[1];
  $('tabs').replaceChildren(...PAGES.map(([page, name], i) => el(`button.c${i + 1}`, { onclick: () => send('view', page), ...(page === state.view ? { 'aria-current': 'page' } : {}) }, name)));
  main.replaceChildren(...pages[state.view]());
  main.scrollTop = top;
  if (focus) [...main.querySelectorAll('button')].find((b) => b.textContent === focus)?.focus();
}

let drawn = '';
onState((s) => {
  if (s.view !== state?.view || s.opened !== state?.opened) {
    sure = '';
    $('main').scrollTop = 0;
    document.activeElement?.blur();
  }
  state = s;
  query = s.query;
  document.documentElement.dataset.palette = s.palette;
  document.documentElement.style.setProperty('--size', `${s.textSize}px`);
  const now = JSON.stringify(s) + sure;
  if (now !== drawn) draw();
  drawn = now;
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.view === 'find' && query) type('');
    else send('back');
  } else if (state.view !== 'find' || e.ctrlKey || e.altKey || e.metaKey) return;
  else if (e.key === 'Backspace') type(query.slice(0, -1));
  else if (e.key === 'Enter' && document.activeElement === document.body) {
    if (query && state.found.length) pick(state.found[0].id);
  } else if (e.key.length === 1 && !(e.key === ' ' && document.activeElement !== document.body)) type(query + e.key);
  else return;
  e.preventDefault();
});
send('ready');
