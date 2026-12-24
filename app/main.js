// Puts Helm on the screen: a frame behind the apps on every screen, and a viewer for Helm's own pages.

import { app, BrowserWindow, ipcMain, nativeTheme, screen, session } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from './engine/engine.js';
import { MemoryFile } from './engine/memory.js';
import { railRoom, screenNames, viewer } from './engine/layout.js';
import { PretendDesktop, WindowsDesktop } from './desktop.js';
import { Files } from './files.js';

const here = import.meta.dirname;
const asShell = process.argv.includes('--shell');
const pretend = process.platform !== 'win32' || process.argv.includes('--pretend');
const folder = process.env.HELM_FOLDER ?? path.join(app.getPath('appData'), 'Helm');

app.setPath('userData', path.join(folder, 'engine'));
// The Chromium inside Electron has a few habits of its own. Helm needs none of them.
for (const s of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability', 'no-pings']) app.commandLine.appendSwitch(s);
// No address can be looked up, by a page or by Chromium itself.
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');

if (!app.requestSingleInstanceLock()) app.exit(0);
else app.whenReady().then(start).catch(fail);

let desktop;
let engine;
let file;
let files;
const frames = new Map(); // screen id to { window, bounds, space, slim }
let page; // the viewer window
let pageScreen; // the screen it is on, or was last
let hello = {};
let battery = null;
let loading = true;
let placing = Promise.resolve();
let taken = ''; // the space that apps have now
let view = 'find';
let query = '';
let opened = 0;
let leaving = false;
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

function fail(error) {
  // Exit code 1 tells helm-native, when it started Helm, to give explorer.exe its place back.
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'problem.txt'), `${new Date().toISOString()} Helm ${app.getVersion()}\n${error?.stack ?? error}\n`);
  } catch {}
  Promise.resolve(desktop?.end()).finally(() => app.exit(1));
}

async function start() {
  nativeTheme.themeSource = 'dark';
  // Helm's pages are files on this PC. Everything else is refused, so nothing learned here can leave.
  const ui = path.join(here, 'ui') + path.sep;
  const inside = (url) => url.startsWith('file:///') && fileURLToPath(url).toLowerCase().startsWith(ui.toLowerCase());
  session.defaultSession.webRequest.onBeforeRequest((request, answer) => answer({ cancel: !inside(request.url) }));
  session.defaultSession.setSpellCheckerEnabled(false); // it would fetch word lists
  session.defaultSession.setPermissionRequestHandler((_page, _what, answer) => answer(false));

  file = new MemoryFile(path.join(folder, 'memory.json'));
  desktop = pretend ? new PretendDesktop() : new WindowsDesktop(path.join(process.resourcesPath, 'native', 'helm-native.exe'));
  engine = new Engine({ desktop, memory: file.load(), save: (m) => file.save(m), onLeave: leave });
  files = new Files({ pc: desktop, engine, places, changed: draw });
  desktop.on('gone', fail);
  desktop.on('state', (s) => {
    battery = s.battery;
    // An app that comes to the front on the screen of Files gets the space.
    const came = s.front !== engine.front && s.windows.find((w) => w.handle === s.front);
    if (view === 'files' && came && came.screen === pageScreen && !page.isFocused()) page.hide();
    engine.see(s.windows, s.front);
    draw();
  });
  desktop.on('key', () => (page.isVisible() && view !== 'files' ? back() : open('find', engine.windows.find((w) => w.handle === engine.front)?.screen)));
  desktop.on('problem', (p) => {
    engine.message = p.text;
    draw();
  });

  page = newWindow({ alwaysOnTop: true });
  page.on('blur', () => {
    // Files can stay open next to an app on another screen.
    const at = view === 'files' && screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (!at || String(at.id) === pageScreen) page.hide();
  });
  page.on('focus', () => view === 'files' && files.glance().catch(fail));
  setInterval(() => page.isVisible() && view === 'files' && files.glance().catch(fail), 2000);
  page.on('close', back);
  ipcMain.on('press', (event, what, ...details) => {
    const from = [...frames].find(([, f]) => f.window.webContents === event.sender)?.[0] ?? pageScreen;
    if (from) engine.screen = from;
    presses[what]?.(...details)?.catch?.(fail);
  });
  await load(page, 'viewer.html');

  hello = await desktop.ask('hello', { pid: process.pid });
  await place();
  await desktop.ask('keys');
  // Helm changes the space for apps itself, so that is no reason to place everything again.
  screen.on('display-metrics-changed', (_e, _display, what) => what.some((w) => w !== 'workArea') && place());
  screen.on('display-added', place);
  screen.on('display-removed', place);

  engine.setApps([...(await places()).filter((p) => !p.note).map((p) => ({ id: `folder:${p.path}`, name: p.name })), ...(await desktop.ask('apps'))]);
  loading = false;
  if (engine.firstDay) engine.message = 'The Windows key opens Find. Press anything, no button is wrong';
  draw();
  await desktop.ask('up');
  if (asShell) await desktop.ask('startup');
}

const handle = (w) => (pretend ? 0 : Number(w.getNativeWindowHandle().readBigUInt64LE()));

function newWindow(more) {
  const w = new BrowserWindow({ show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, backgroundColor: '#000000', title: 'LCARS Helm', thickFrame: false, webPreferences: { preload: path.join(here, 'preload.cjs'), spellcheck: false }, ...more });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('render-process-gone', (_e, d) => d.reason !== 'clean-exit' && !leaving && !w.isDestroyed() && fail(new Error(`a page stopped: ${d.reason}`)));
  w.on('close', (e) => !leaving && e.preventDefault());
  return w;
}

async function load(w, file) {
  await w.loadFile(path.join(here, 'ui', file));
  const own = path.join(folder, 'style.css');
  if (fs.existsSync(own)) await w.webContents.insertCSS(fs.readFileSync(own, 'utf8'));
}

async function newFrame(bounds) {
  const window = newWindow({ ...bounds, focusable: false, enableLargerThanScreen: true });
  window.on('close', leave);
  await load(window, 'frame.html');
  return { window };
}

/** Between screens with different scaling, Windows changes the size on arrival. The second time it stays. */
function setBounds(w, bounds) {
  w.setBounds(bounds);
  if (JSON.stringify(w.getBounds()) !== JSON.stringify(bounds)) w.setBounds(bounds);
}

/** Puts a frame on every screen, and gives apps the space inside it. One at a time, since screens can change in bursts. */
function place() {
  placing = placing.then(arrange);
  return placing;
}

async function arrange() {
  if (leaving) return;
  const main = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays().sort((a, b) => (b.id === main.id) - (a.id === main.id));
  if (!displays.length) return; // all of them are off for now

  const screens = [];
  const names = screenNames(displays, main);
  for (const [i, { id: number, bounds }] of displays.entries()) {
    const id = String(number);
    const space = (slim) => {
      const box = viewer({ ...bounds, side: engine.memory.side, textSize: engine.textSize, slim });
      return { ...box, x: box.x + bounds.x, y: box.y + bounds.y };
    };
    const roomy = space(false).width >= 320 && space(false).height >= 240;
    if (i > 0 && (bounds.width < 400 || bounds.height < 300)) continue; // a small extra display, not one for apps
    // Other screens start with only an edge. After that it is how the user left it.
    const slim = !roomy || (engine.memory.frames[id] ?? (i === 0 ? 'full' : 'slim')) === 'slim';
    screens.push({ id, name: names[i], bounds, slim, space: space(slim) });
  }

  for (const [id, f] of frames) {
    if (screens.some((s) => s.id === id)) continue;
    frames.delete(id);
    f.window.destroy();
  }
  if (!frames.has(pageScreen)) {
    page.hide();
    pageScreen = screens[0].id;
  }
  for (const { id, bounds, slim, space } of screens) {
    if (!frames.has(id)) frames.set(id, await newFrame(bounds));
    const f = Object.assign(frames.get(id), { bounds, slim, space });
    setBounds(f.window, bounds);
    if (!f.window.isVisible()) f.window.showInactive();
  }
  engine.room = railRoom(screens[0].bounds.height, engine.textSize);
  setBounds(page, frames.get(pageScreen).space);

  // The taskbar only goes now that the frames are really there.
  await desktop.ask('frame', { windows: [...frames.values()].map((f) => handle(f.window)) });
  const spaces = screens.map(({ id, slim, space }) => {
    const r = pretend ? space : screen.dipToScreenRect(null, space);
    return { screen: id, fill: !slim, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height };
  });
  // Asking again for the same space would only make windows move for nothing.
  if (JSON.stringify(spaces) !== taken) {
    taken = JSON.stringify(spaces);
    engine.screensChange();
    await desktop.ask('space', { spaces });
  }
  engine.setScreens(screens.map(({ id, name }) => ({ id, name })));
  draw();
}

// ---- What the pages show ----

function draw() {
  const m = engine.memory;
  const look = { palette: m.palette, side: m.side, textSize: engine.textSize };
  const slimScreens = new Set([...frames].filter(([, f]) => f.slim).map(([id]) => id));
  for (const [id, f] of frames) {
    const current = engine.currentOn(id);
    const filesHere = view === 'files' && page.isVisible() && pageScreen === id;
    // Files counts as the one in use where it is on the screen: by the segment of its folder, or else by its own.
    const lit = filesHere ? engine.spot(`folder:${files.folder}`) ?? engine.spot('helm:files') : current;
    // A lower screen shows the segments with the most weight, still in their usual order.
    const room = railRoom(f.bounds.height, engine.textSize);
    const kept = m.spots.length > room ? new Set([...m.spots].sort((a, b) => engine.weight(b) - engine.weight(a)).slice(0, room)) : null;
    const spots = kept ? m.spots.filter((s) => kept.has(s)) : m.spots;
    const inRail = new Set(spots.map((s) => s.exe).filter(Boolean));
    const other = engine.otherScreen(id);
    // The windows of this screen, and of screens that only have an edge.
    const near = engine.windows.filter((w) => !frames.has(w.screen) || w.screen === id || slimScreens.has(w.screen));
    f.window.webContents.send('state', {
      ...look, slim: f.slim, battery, message: engine.message, canTakeBack: engine.canTakeBack, after: current?.name,
      send: other && { name: other.name, can: !!engine.topOn(id) },
      spots: spots.map((s) => ({ key: s.id, name: s.name, color: s.color, weight: engine.weight(s), open: engine.isOpen(s) || (filesHere && s === lit), current: s === lit })),
      next: engine.next(4, id).map((e) => ({ key: e.id, name: e.name })),
      // A window needs a button of its own when the side column has none for it, or when its app has more than one.
      open: near.filter((w) => !inRail.has(w.exe) || engine.windows.filter((x) => x.exe === w.exe).length > 1).slice(0, 6).map((w) => ({ key: w.handle, name: w.title })),
    });
  }
  if (!page.isVisible()) return;
  const name = (id) => engine.entry(id)?.name ?? engine.spot(id)?.name ?? id;
  page.webContents.send('state', {
    ...look, view, query, opened, loading, text: m.text, version: app.getVersion(), installed: hello.installed, canReplace: process.platform === 'win32',
    asking: engine.asking, asked: engine.askedSpot && { id: engine.askedSpot.id, name: engine.askedSpot.name },
    found: view === 'find' ? engine.find(query).slice(0, 60).map(({ id, name: n }) => ({ id, name: n })) : [],
    keys: view === 'find' ? engine.nextKeys(query) : [],
    files: view === 'files' && files.view(),
    slim: frames.get(pageScreen)?.slim && { message: engine.message, canTakeBack: engine.canTakeBack },
    knows: view === 'knows' && {
      spots: m.spots.map((s) => ({ id: s.id, name: s.name, presses: s.parts.reduce((a, b) => a + b, 0) })),
      next: Object.entries(m.next).flatMap(([from, after]) => Object.entries(after).map(([to, count]) => ({ from, to, count, fromName: name(from), toName: name(to) }))).sort((a, b) => b.count - a.count),
      screens: engine.screens.length,
      homes: Object.entries(m.homes).map(([exe, id]) => ({ exe, name: engine.appOf(exe), screen: engine.screenName(id) })),
      folders: engine.usualFolders(20).map((f) => ({ path: f, name: files.nameOf(f) })),
      words: Object.entries(m.words).map(([word, id]) => ({ word, name: name(id) })),
    },
  });
}

/** Folders to start from. Drives come with a note on the room that is left. */
async function places() {
  const home = os.homedir();
  const known = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'].flatMap((name) => {
    try {
      // Windows knows where these really are, such as in OneDrive.
      return [{ name, path: pretend ? path.join(home, name) : app.getPath(name.toLowerCase()) }];
    } catch {
      return [];
    }
  });
  const drives = process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZAB'].map((d) => ({ name: `Drive ${d}`, path: `${d}:\\`, drive: true })) : [{ name: 'This disk', path: '/', drive: true }];
  // A network drive that is away can take very long to say so.
  const soon = (work) => Promise.race([work.catch(() => null), new Promise((r) => setTimeout(r, 700, null))]);
  const there = await Promise.all([{ name: 'Home', path: home }, ...known, ...drives].map(async ({ drive, ...p }) => {
    if (!drive) return (await soon(fs.promises.stat(p.path))) && p;
    const s = await soon(fs.promises.statfs(p.path));
    return s && { ...p, note: `${Math.round((s.bavail * s.bsize) / 1e9).toLocaleString()} GB free` };
  }));
  const seen = new Set();
  return there.filter((p) => p && !seen.has(p.path) && seen.add(p.path));
}

async function open(which, on = engine.screen, folder = undefined) {
  engine.screen = frames.has(on) ? on : [...frames.keys()][0];
  if (pageScreen !== engine.screen) {
    page.hide();
    pageScreen = engine.screen;
    setBounds(page, frames.get(pageScreen).space);
  }
  if (!page.isVisible() || which !== view) {
    query = '';
    files.type('');
    opened++;
  }
  view = which;
  if (which === 'files') files.open(folder).catch(fail);
  if (!page.isVisible()) {
    page.show();
    if (!pretend) await desktop.show(handle(page));
  }
  draw();
}

/** Back to the app that was in use. */
function back() {
  if (engine.asking) engine.neverMind();
  page.hide();
  query = '';
  draw();
}

/** After a press, the app gets the space. The viewer only opens again to ask what was meant. */
async function did(work) {
  if (!engine.page) page.hide();
  query = '';
  await work;
  // The press can also have been for a page of Helm's own.
  const id = engine.page;
  engine.page = null;
  if (id) await open('files', engine.screen, id.startsWith('folder:') ? id.slice(7) : undefined);
  else draw();
}

/** What the Files page may ask of files.js. */
const inFilesPage = new Set(['go', 'up', 'type', 'more', 'mark', 'markAll', 'unmark', 'sortBy', 'hold', 'letGo', 'keep', 'put', 'trash', 'rename', 'newFolder']);

const presses = {
  ready: async () => engine && page && hello.explorer !== undefined && draw(),
  spot: (id) => did(engine.pressSpot(id)),
  next: (id) => did(engine.pressNext(id)),
  send: () => did(engine.sendOver(engine.screen)),
  window: (h) => did(engine.showWindow(h)),
  pick: (id, q) => did(engine.pick(id, q)),
  view: (v) => open(v),
  back: async () => back(),
  query: async (q) => {
    query = q;
    draw();
  },
  wrong: async () => {
    const inFiles = ['file', 'files'].includes(engine.last?.source);
    await engine.notWhatIMeant();
    await open(inFiles ? 'files' : 'find');
  },
  never: async () => back(),
  off: async (id) => {
    const asking = engine.asking;
    engine.takeOff(id);
    if (asking) back();
    else draw();
  },
  forget: async () => {
    engine.forgetEverything();
    draw();
  },
  'forget-next': async (from, to) => {
    engine.forgetNext(from, to);
    draw();
  },
  'forget-word': async (word) => {
    engine.forgetWord(word);
    draw();
  },
  'forget-home': async (exe) => {
    engine.forgetHome(exe);
    draw();
  },
  change: async (settings) => {
    engine.change(settings);
    await place();
  },
  slim: async () => {
    const id = engine.screen;
    engine.change({ frames: { ...engine.memory.frames, [id]: frames.get(id).slim ? 'full' : 'slim' } });
    page.hide();
    await place();
  },
  files: async (what, ...details) => {
    if (!inFilesPage.has(what)) return;
    await files[what](...details);
    draw();
  },
  'open-file': async (at, name) => {
    const { folder } = files;
    if (!(await engine.openFile(at, name))) return draw();
    engine.useFolder(folder);
    page.hide();
    draw();
  },
  'open-with': (at) => tryTo(desktop.open(`with:${at}`)),
  bin: () => tryTo(desktop.open('file:shell:RecycleBinFolder')),
  'forget-folder': async (folder) => {
    engine.forgetFolder(folder);
    draw();
  },
  file: () => tryTo(desktop.open(`file:${file.file}`)),
  settings: (which) => tryTo(desktop.open(`settings:${which}`)),
  web: (address) => tryTo(desktop.open(`web:${address}`)),
  install: () => tryTo(install()),
  uninstall: () => tryTo(uninstall()),
  leave: () => leave(),
};

/** For what is worth telling, but not worth stopping for. */
async function tryTo(work) {
  try {
    await work;
  } catch (e) {
    engine.message = e.message;
  }
  draw();
}

// ---- In place of explorer.exe ----

async function install() {
  // Windows will look for Helm at the same place at every sign-in, so give it one where nobody tidies up.
  const from = path.dirname(process.execPath);
  const to = path.join(process.env.LOCALAPPDATA, 'Programs', 'Helm');
  if (path.relative(from, to)) {
    engine.message = 'Copying Helm to its own place';
    draw();
    await fs.promises.rm(to, { recursive: true, force: true });
    await fs.promises.cp(from, to, { recursive: true });
  }
  await desktop.ask('install', { program: path.join(to, 'resources', 'native', 'helm-native.exe') });
  hello.installed = true;
  engine.message = 'Helm takes the place of explorer.exe when you next sign in';
}

async function uninstall() {
  await desktop.ask('uninstall');
  hello.installed = false;
  engine.message = 'Explorer.exe is back in its place from your next sign-in';
}

/** Hands the screen back to Windows. Without explorer.exe running, brings it up first. */
async function leave() {
  if (leaving) return;
  if (files?.busy) {
    engine.message = 'Files is still busy. Helm leaves when it is done';
    draw();
    await files.busy.catch(() => {});
  }
  if (leaving) return;
  if (!hello.explorer && !(await desktop.ask('explorer').catch(() => false))) {
    engine.message = 'Windows would not bring its desktop up, so Helm stays';
    draw();
    return;
  }
  leaving = true;
  await desktop.end();
  app.exit(0);
}

app.on('window-all-closed', () => {});
app.on('second-instance', () => engine && !loading && open('find'));
