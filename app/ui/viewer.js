// Helm's own pages: find, what Helm knows, setup, about. Drawn from the state that main.js sends.

const $ = (id) => document.getElementById(id);
const { send, onState } = window.helm;
let state;
let query = '';
let sure = ''; // the action that waits for a second press
let naming = null; // in Files: { file } or { folder: true }, with the text so far and the part that is selected

const PAGES = [['find', 'Find'], ['files', 'Files'], ['knows', 'What Helm knows'], ['setup', 'Setup'], ['about', 'About']];
const PALETTES = [['galaxy', 'Galaxy Class'], ['sovereign', 'Sovereign Class'], ['intrepid', 'Intrepid Class'], ['california', 'California Class'], ['constitution', 'Constitution-III Class'], ['defiant', 'Defiant Class'], ['redalert', 'Red alert']];
const PRIVACY = [['privacy-general', 'Ads and suggestions'], ['privacy-feedback', 'What Windows reports'], ['privacy-activityhistory', 'Activity history'], ['privacy-speechtyping', 'Typing and inking'], ['privacy-location', 'Location'], ['cortana-permissions', 'Search']];

const KINDS = [
  [/^(jpe?g|png|gif|webp|bmp|svg|heic|tiff?|ico|psd|xcf|raw)$/, 1], [/^(mp[34]|m4[av]|wav|flac|ogg|opus|mkv|mov|avi|webm|wma|wmv)$/, 2],
  [/^(txt|md|pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|epub|html?)$/, 3], [/^(exe|msi|bat|cmd|ps1|lnk|url|apk|com|scr)$/, 4],
];
const ending = (name) => (/[^.]\.([^. ]{1,5})$/.exec(name)?.[1] ?? '').toLowerCase();
const size = (n) => { let u = 0; while (n >= 1000 && u < 4) { n /= 1000; u++; } return `${n.toLocaleString([], { maximumFractionDigits: u && n < 10 ? 1 : 0 })} ${['bytes', 'KB', 'MB', 'GB', 'TB'][u]}`; };
const when = (ms) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
};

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

  files() {
    const f = state.files;
    if (!f) return [el('p', {}, 'Looking')];
    const ask = (...what) => send('files', ...what);
    const places = f.places.map((p, i) => {
      const b = button(p.name, i, () => ask('go', p.path), { title: p.note ? `${p.path}, ${p.note}` : p.path, ...(p.path === f.folder ? { 'aria-current': 'true' } : {}) });
      b.style.setProperty('--weight', p.weight.toFixed(3));
      if (p.note) b.append(el('small', {}, p.note));
      return b;
    });
    if (state.canReplace) places.push(button('Recycle Bin', 4, () => send('bin')));

    const crumbs = f.crumbs.map((c, i) => el(`button.c${i === f.crumbs.length - 1 ? 0 : 2}`, { onclick: () => ask('go', c.path), title: c.path, ...(c.path === f.folder ? { 'aria-current': 'true' } : {}) }, c.name));
    const heads = [['name', 'Name'], ['newest', 'Newest'], ['largest', 'Largest']].map(([key, name], i) => button(name, i + 1, () => ask('sortBy', key), { 'aria-pressed': String(f.sort === key) }));

    const rows = f.entries.map((e) => {
      const end = ending(e.name);
      const color = e.folder ? 0 : KINDS.find(([re]) => re.test(end))?.[1] ?? 5;
      const cap = el(`button.cap.c${color}`, { onclick: () => ask('mark', e.path), tabIndex: -1, title: `Mark ${e.name}`, 'aria-pressed': String(e.marked), 'aria-label': `Mark ${e.name}` }, e.folder ? 'Folder' : end);
      const name = naming?.file === e.path ? nameField() : el(`button.name.c${color}`, { onclick: () => (e.folder ? ask('go', e.path) : send('open-file', e.path, e.name)), title: e.name }, e.name);
      return el(e.marked ? 'div.file.marked' : 'div.file', {}, cap, name, el('span', {}, when(e.changed)), el('span', {}, e.folder ? '' : size(e.size)));
    });
    if (naming?.folder) rows.unshift(el('div.file', {}, el('div.cap.c0', {}, 'Folder'), nameField()));
    if (f.count > f.entries.length) rows.push(el('div.choices', {}, el('p', {}, `${f.entries.length} of ${f.count.toLocaleString()} are here. Type part of a name to see fewer.`), button('Show more', 3, () => ask('more'))));
    if (!rows.length) rows.push(el('p', {}, f.trouble ? `This folder can’t be opened: ${f.trouble}.` : f.query ? 'Nothing here has that in its name.' : f.all ? 'Everything in here is hidden.' : 'Nothing in here.'));

    const does = [];
    const say = (text) => does.push(el('span.say', {}, text));
    if (state.slim?.canTakeBack) does.push(button('Not what I meant', 4, () => send('wrong')));
    if (f.marked) {
      const one = f.entries.find((e) => e.marked);
      say(`${f.marked} marked`);
      does.push(button('Copy', 1, () => ask('hold', 'copy')), button('Move', 2, () => ask('hold', 'move')));
      if (f.marked === 1 && one) does.push(button('Rename', 3, () => rename(one)));
      if (f.oneFile && one && state.canReplace) does.push(button('Open with', 5, () => send('open-with', one.path)));
      does.push(button('Delete', 4, () => ask('trash')));
      if (f.marked < f.count) does.push(button('Mark all', 0, () => ask('markAll')));
      does.push(button('Unmark', 5, () => ask('unmark')));
    } else if (f.held) {
      say(`${f.held.what} to ${f.held.how}. Go to where it should be`);
      does.push(button('Put here', 0, () => ask('put'), { disabled: f.busy }), button('New folder', 1, newFolder), button('Never mind', 5, () => ask('letGo')));
    } else {
      say(state.slim?.message || 'Press the color before a name to mark it');
      does.push(button('New folder', 1, newFolder), button(f.hidden ? 'Hide hidden' : 'Show hidden', 2, () => send('change', { hidden: !f.hidden })));
      if (!f.kept) does.push(button('Keep on the frame', 3, () => ask('keep')));
    }

    return [
      el('nav', { id: 'places', 'aria-label': 'Places' }, ...places),
      el('div', { id: 'folder' },
        el('nav', { id: 'crumbs', 'aria-label': 'Where this folder is' }, ...crumbs),
        el('div', { id: 'heads' }, el(f.query ? 'div' : 'div.empty', { id: 'filter' }, f.query || 'Type part of a name'), ...heads),
        el('div', { id: 'list' }, ...rows),
        el('div', { id: 'does' }, ...does)),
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
      list('Folders you use', k.folders.map((f) => el('div.row', {}, el('span', { title: f.path }, `${f.name}: ${f.path}`), button('Forget', 5, () => send('forget-folder', f.path)))), 'Nothing yet. The folders where you open files show up here, and get more room in Files.'),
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

function newFolder() {
  naming = { folder: true, text: 'New folder', from: 0, to: 10 };
  $('list').scrollTop = 0;
  draw();
}

function rename({ path, name, folder }) {
  const dot = name.lastIndexOf('.');
  naming = { file: path, text: name, from: 0, to: folder || dot < 1 ? name.length : dot };
  draw();
}

/** Where a name is typed, in the place of the name itself. */
function nameField() {
  const field = el('input.name', { value: naming.text, spellcheck: false, maxLength: 200, 'aria-label': 'Name' });
  const keep = () => naming && Object.assign(naming, { text: field.value, from: field.selectionStart, to: field.selectionEnd });
  field.addEventListener('input', keep);
  field.addEventListener('keyup', keep);
  field.addEventListener('pointerup', keep);
  field.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    const { file } = naming;
    naming = null;
    if (e.key === 'Enter') send('files', ...(file ? ['rename', file, field.value] : ['newFolder', field.value]));
    draw();
  });
  return field;
}

function draw() {
  const main = $('main');
  const list = $('list')?.scrollTop;
  const top = main.scrollTop;
  const focus = document.activeElement?.closest('main') && document.activeElement.textContent;
  $('title').textContent = state.view === 'find' ? (state.asking ? 'What did you want?' : 'Open') : PAGES.find(([p]) => p === state.view)[1];
  $('tabs').replaceChildren(...PAGES.map(([page, name], i) => el(`button.c${i + 1}`, { onclick: () => send('view', page), ...(page === state.view ? { 'aria-current': 'page' } : {}) }, name)));
  main.className = state.view;
  main.replaceChildren(...pages[state.view]());
  main.scrollTop = top;
  if ($('list')) $('list').scrollTop = list ?? 0;
  const field = main.querySelector('input');
  if (field) {
    field.focus();
    field.setSelectionRange(naming.from, naming.to);
    return;
  }
  if (focus) [...main.querySelectorAll('button')].find((b) => b.textContent === focus)?.focus();
}

let drawn = '';
onState((s) => {
  if (s.view !== state?.view || s.opened !== state?.opened) {
    sure = '';
    $('main').scrollTop = 0;
    document.activeElement?.blur();
    naming = null;
  }
  if (s.files?.folder !== state?.files?.folder) {
    naming = null;
    if ($('list')) $('list').scrollTop = 0;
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

/** In Files, typing narrows the folder down. Backspace on nothing goes up, and Enter opens the first. */
function filesKey(e) {
  const f = state.files;
  if (!f || e.altKey || e.metaKey) return false;
  if (e.ctrlKey) {
    const how = { c: 'copy', x: 'move' }[e.key];
    if (how) send('files', 'hold', how);
    else if (e.key === 'v') send('files', 'put');
    else if (e.key === 'a') send('files', 'markAll');
    else if (e.key === 'z') send('wrong');
    else return false;
  } else if (e.key === 'Escape') {
    if (f.query) send('files', 'type', '');
    else if (f.marked) send('files', 'unmark');
    else send('back');
  } else if (e.key === 'Backspace') {
    if (f.query) send('files', 'type', f.query.slice(0, -1));
    else send('files', 'up');
  } else if (e.key === 'Delete') send('files', 'trash');
  else if (e.key === 'Enter' && document.activeElement === document.body) {
    if (f.query && f.entries.length) document.querySelector('#list .name').click();
  } else if (e.key.length === 1 && !(e.key === ' ' && document.activeElement !== document.body)) send('files', 'type', (f.query + e.key).trimStart().slice(0, 60));
  else return false;
  return true;
}

document.addEventListener('keydown', (e) => {
  if (state?.view === 'files') {
    if (filesKey(e)) e.preventDefault();
    return;
  }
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
