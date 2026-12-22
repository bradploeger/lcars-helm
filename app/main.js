// Puts Helm on the screen: a frame behind the apps, and a viewer for Helm's own pages.

import { app, BrowserWindow, ipcMain, nativeTheme, screen, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from './engine/engine.js';
import { MemoryFile } from './engine/memory.js';
import { railRoom, viewer } from './engine/layout.js';
import { PretendDesktop, WindowsDesktop } from './desktop.js';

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
let frame;
let page; // the viewer window
let hello = {};
let battery = null;
let loading = true;
let slim = false;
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
  desktop.on('gone', fail);
  desktop.on('state', (s) => {
    battery = s.battery;
    engine.see(s.windows, s.front);
    draw();
  });
  desktop.on('key', () => (page.isVisible() ? back() : open('find')));
  desktop.on('problem', (p) => {
    engine.message = p.text;
    draw();
  });

  const look = { show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, backgroundColor: '#000000', title: 'Helm', webPreferences: { preload: path.join(here, 'preload.cjs'), spellcheck: false } };
  frame = new BrowserWindow({ ...look, focusable: false, enableLargerThanScreen: true });
  page = new BrowserWindow({ ...look, alwaysOnTop: true });
  page.on('blur', () => page.hide());
  for (const w of [frame, page]) {
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.on('render-process-gone', (_e, d) => d.reason !== 'clean-exit' && !leaving && fail(new Error(`a page stopped: ${d.reason}`)));
    w.on('close', (e) => {
      if (leaving) return;
      e.preventDefault();
      if (w === frame) leave();
      else back();
    });
  }
  ipcMain.on('press', (_event, what, ...details) => presses[what]?.(...details)?.catch?.(fail));
  await Promise.all([frame.loadFile(path.join(here, 'ui', 'frame.html')), page.loadFile(path.join(here, 'ui', 'viewer.html'))]);
  const own = path.join(folder, 'style.css');
  if (fs.existsSync(own)) for (const w of [frame, page]) await w.webContents.insertCSS(fs.readFileSync(own, 'utf8'));

  hello = await desktop.ask('hello', { pid: process.pid });
  // The taskbar only goes once the frame is really there.
  frame.setBounds(screen.getPrimaryDisplay().bounds);
  frame.showInactive();
  await place();
  await desktop.ask('frame', { window: handle(frame) });
  await desktop.ask('keys');
  screen.on('display-metrics-changed', place);
  screen.on('display-added', place);
  screen.on('display-removed', place);

  engine.setApps(await desktop.ask('apps'));
  loading = false;
  if (engine.firstDay) engine.message = 'The Windows key opens Find. Press anything, no button is wrong';
  draw();
  await desktop.ask('up');
  if (asShell) await desktop.ask('startup');
}

const handle = (w) => (pretend ? 0 : Number(w.getNativeWindowHandle().readBigUInt64LE()));

/** Puts the frame over the whole main screen, and gives apps the space inside it. */
async function place() {
  if (leaving) return;
  const { bounds } = screen.getPrimaryDisplay();
  engine.room = railRoom(bounds.height, engine.textSize);
  frame.setBounds(bounds);
  const space = viewer({ ...bounds, side: engine.memory.side, textSize: engine.textSize, slim });
  space.x += bounds.x;
  space.y += bounds.y;
  page.setBounds(space);
  if (!pretend) {
    const r = screen.dipToScreenRect(frame, space);
    await desktop.ask('space', { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height });
  }
  draw();
}

// ---- What the pages show ----

function draw() {
  const m = engine.memory;
  const look = { palette: m.palette, side: m.side, textSize: engine.textSize };
  const current = engine.current;
  const inRail = new Set(m.spots.map((s) => s.exe).filter(Boolean));
  frame.webContents.send('state', {
    ...look, slim, battery, message: engine.message, canTakeBack: engine.canTakeBack, after: current?.name,
    spots: m.spots.map((s) => ({ key: s.id, name: s.name, color: s.color, weight: engine.weight(s), open: engine.isOpen(s), current: s === current })),
    next: engine.next(4).map((e) => ({ key: e.id, name: e.name })),
    // A window needs a button of its own when the side column has none for it, or when its app has more than one.
    open: engine.windows.filter((w) => !inRail.has(w.exe) || engine.windows.filter((x) => x.exe === w.exe).length > 1).slice(0, 6).map((w) => ({ key: w.handle, name: w.title })),
  });
  if (!page.isVisible()) return;
  const name = (id) => engine.entry(id)?.name ?? engine.spot(id)?.name ?? id;
  page.webContents.send('state', {
    ...look, view, query, opened, loading, text: m.text, version: app.getVersion(), installed: hello.installed, canReplace: process.platform === 'win32',
    asking: engine.asking, asked: engine.askedSpot && { id: engine.askedSpot.id, name: engine.askedSpot.name },
    found: view === 'find' ? engine.find(query).slice(0, 60).map(({ id, name: n }) => ({ id, name: n })) : [],
    keys: view === 'find' ? engine.nextKeys(query) : [],
    knows: view === 'knows' && {
      spots: m.spots.map((s) => ({ id: s.id, name: s.name, presses: s.parts.reduce((a, b) => a + b, 0) })),
      next: Object.entries(m.next).flatMap(([from, after]) => Object.entries(after).map(([to, count]) => ({ from, to, count, fromName: name(from), toName: name(to) }))).sort((a, b) => b.count - a.count),
      words: Object.entries(m.words).map(([word, id]) => ({ word, name: name(id) })),
    },
  });
}

async function open(which) {
  if (slim) await presses.slim();
  if (!page.isVisible() || which !== view) {
    query = '';
    opened++;
  }
  view = which;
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
  page.hide();
  query = '';
  await work;
  engine.room = railRoom(screen.getPrimaryDisplay().bounds.height, engine.textSize);
  draw();
}

const presses = {
  ready: async () => engine && frame && page && hello.explorer !== undefined && draw(),
  spot: (id) => did(engine.pressSpot(id)),
  next: (id) => did(engine.pressNext(id)),
  window: (h) => did(engine.showWindow(h)),
  pick: (id, q) => did(engine.pick(id, q)),
  view: (v) => open(v),
  back: async () => back(),
  query: async (q) => {
    query = q;
    draw();
  },
  wrong: async () => {
    await engine.notWhatIMeant();
    await open('find');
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
  change: async (settings) => {
    engine.change(settings);
    await place();
  },
  slim: async () => {
    slim = !slim;
    page.hide();
    await place();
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
