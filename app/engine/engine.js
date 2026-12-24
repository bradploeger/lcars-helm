// Carries out presses, learns from them, and takes them back. Knows nothing about the screen.

import { find, nextKeys, normal } from './finder.js';
import { emptyMemory } from './memory.js';

const FILES = { id: 'helm:files', name: 'Files' };

export const BUILT_IN = [
  FILES,
  { id: 'sys:lock', name: 'Lock' },
  { id: 'sys:sleep', name: 'Sleep' },
  { id: 'sys:restart', name: 'Restart' },
  { id: 'sys:shutdown', name: 'Shut down' },
  { id: 'sys:quick', name: 'Sound and Wi-Fi' },
  { id: 'sys:notifications', name: 'Notifications' },
  { id: 'sys:leave', name: 'Leave Helm' },
];

// A plain start: one app for each everyday job.
const FIRST_JOBS = [
  ['Google Chrome', 'Firefox', 'Mozilla Firefox', 'Brave', 'Vivaldi', 'Opera', 'Microsoft Edge'],
  ['Thunderbird', 'Mozilla Thunderbird', 'Outlook', 'Outlook (new)', 'Outlook (classic)', 'Mail'],
  ['Files'], ['Notepad'], ['Photos'], ['Terminal', 'Windows PowerShell'], ['Settings'],
];

const SECOND = 1000;
const DAY = 86400 * SECOND;
const CLOSE_WITHIN = 30 * SECOND;
const LEARN_WITHIN = 20 * SECOND;
const PLACE_WITHIN = 10 * SECOND;

const isSystem = (id) => id.startsWith('sys:');
/** Opens in Helm itself: Files, or a folder in it. */
const isPage = (id) => id === FILES.id || id.startsWith('folder:');

export class Engine {
  /**
   * @param desktop { open(id), stop(id), show(window), close(window), move(window, screen) }, each returning a promise
   * @param memory what was saved, or null on the first day
   */
  constructor({ desktop, memory, save, now = Date.now, onLeave = () => {} }) {
    Object.assign(this, { desktop, save, now, onLeave });
    this.firstDay = !memory;
    this.memory = memory ?? emptyMemory();
    this.entries = [...BUILT_IN];
    this.windows = [];
    this.front = 0;
    this.message = '';
    this.asking = false;
    this.last = null;
    this.room = 9;
    this.page = null; // the id of a page that the last press asked for, until main.js shows it
    this.screens = []; // { id, name }, the main one first
    this.screen = null; // the one being pressed on
    this.seen = new Map(); // window handle to { screen, since }
    this.sent = new Map(); // window handle to { to, at }, for moves that Helm itself asked for
  }

  setApps(apps) {
    const seen = new Set();
    this.entries = [...apps, ...BUILT_IN].filter((e) => !seen.has(e.id) && seen.add(e.id));
    if (this.firstDay && !this.memory.spots.length) {
      for (const names of FIRST_JOBS) {
        const app = names.map((n) => this.entries.find((e) => e.name.toLowerCase() === n.toLowerCase())).find(Boolean);
        if (app) this.#addSpot(app);
      }
      this.save(this.memory);
    }
    if (this.memory.version < 2) {
      // From before Files was there. It joins a column that has room; Find has it either way.
      this.memory.version = 2;
      if (!this.spot(FILES.id) && this.memory.spots.length < this.room) this.#addSpot(FILES);
      this.message = 'New in Helm: Files. Find has it too';
      this.save(this.memory);
    }
  }

  // ---- What to show ----

  #decayed(spot) {
    return spot.score * 0.5 ** (Math.max(0, this.now() - spot.used) / DAY / 21);
  }

  #part() {
    const h = new Date(this.now()).getHours();
    return h < 5 || h >= 22 ? 0 : h < 12 ? 1 : h < 17 ? 2 : 3;
  }

  /** How much room a segment has earned. Unused ones shrink by half every three weeks. */
  weight(spot) {
    const presses = spot.parts.reduce((a, b) => a + b, 0);
    const time = presses >= 8 ? 0.7 + (0.6 * spot.parts[this.#part()]) / presses : 1;
    return (1 + Math.min(11, this.#decayed(spot))) * time;
  }

  /** Larger when many of the last presses were wrong. */
  get textSize() {
    const m = this.memory.misses;
    const ease = m.length < 10 ? 0 : Math.min(1, (m.filter(Boolean).length / m.length) * 3);
    return Math.round(20 + ease * 8 + this.memory.text * 4);
  }

  #spotOf(window) {
    const fits = this.memory.spots.filter((s) => s.exe === window.exe);
    return fits.length === 1 ? fits[0] : undefined;
  }

  /** The window in use on a screen. When the one in front is on another screen, that is the topmost one here. */
  topOn(screen) {
    const front = this.windows.find((w) => w.handle === this.front);
    if (this.screens.length < 2 || !screen || (front && (front.screen ?? screen) === screen)) return front;
    return this.windows.find((w) => w.screen === screen && !w.small);
  }

  /** The segment of the app in use on a screen. */
  currentOn(screen) {
    const w = this.topOn(screen);
    return w && this.#spotOf(w);
  }

  /** The segment of the app in use. */
  get current() {
    return this.currentOn(this.screen);
  }

  isOpen(spot) {
    return this.windows.some((w) => this.#spotOf(w) === spot);
  }

  entry(id) {
    // Any folder can be on the frame, also one that Find doesn't list.
    return this.entries.find((e) => e.id === id) ?? (id?.startsWith('folder:') ? this.spot(id) : undefined);
  }

  spot(id) {
    return this.memory.spots.find((s) => s.id === id);
  }

  /** What usually comes after the app in use. Twice makes a habit. */
  next(count, screen = this.screen) {
    const from = this.currentOn(screen)?.id;
    return Object.entries(this.memory.next[from] ?? {})
      .filter(([to, n]) => n >= 2 && to !== from)
      .sort((a, b) => b[1] - a[1])
      .map(([to]) => this.entry(to))
      .filter(Boolean)
      .slice(0, count);
  }

  find(query) {
    return find(this.entries, query, this.memory.words, (e) => {
      const s = this.spot(e.id);
      return s ? this.weight(s) : 0;
    });
  }

  nextKeys(query) {
    return nextKeys(this.entries, query, this.memory.words);
  }

  // ---- Presses ----

  pressSpot(id) {
    const spot = this.spot(id);
    return spot && this.#do('rail', this.entry(id) ?? { id, name: spot.name }, spot);
  }

  pressNext(id) {
    const entry = this.entry(id);
    return entry && this.#do('next', entry, this.spot(id));
  }

  /** A pick in Find. While asking, it is the answer to what was meant. */
  pick(id, query = '') {
    const entry = this.entry(id);
    if (!entry) return undefined;
    const word = normal(query);
    if (word.length >= 2) this.memory.words[word] = id;
    return this.asking ? this.#answer(entry) : this.#do('find', entry, this.spot(id));
  }

  async showWindow(handle) {
    const w = this.windows.find((x) => x.handle === handle);
    if (!w) return;
    this.last = null;
    this.asking = false;
    this.message = w.title;
    await this.desktop.show(handle);
  }

  async #do(source, entry, spot, learn = true) {
    this.asking = false;
    this.last = null;
    if (entry.id === 'sys:leave') return this.onLeave();

    const context = this.current?.id;
    const press = {
      source, entry, spot, context, screen: this.screen, placed: new Set(), at: this.now(), before: new Set(this.windows.map((w) => w.handle)),
      old: spot && { score: spot.score, used: spot.used, parts: [...spot.parts] },
    };
    const its = spot ? this.windows.filter((w) => this.#spotOf(w) === spot) : [];
    const open = its.find((w) => w.screen === this.screen) ?? its[0];
    const page = isPage(entry.id);
    try {
      if (page) this.page = entry.id;
      else if (open) await this.desktop.show(open.handle);
      else await this.desktop.open(entry.id);
    } catch (e) {
      this.message = `${entry.name} would not open: ${e.message}`;
      return undefined;
    }

    press.started = !open && !page;
    if (entry.id === 'sys:restart' || entry.id === 'sys:shutdown') this.message = `${entry.name} in 20 seconds`;
    else this.message = open || page || isSystem(entry.id) ? entry.name : `Opening ${entry.name}`;

    // Turning the PC off is not a habit to build a bigger button for.
    if (learn && !isSystem(entry.id)) {
      if (!spot) {
        const before = [...this.memory.spots];
        press.spot = spot = this.#addSpot(entry);
        press.added = spot && before; // the column as it was, for taking the press back
      }
      if (spot) {
        spot.score = Math.min(30, this.#decayed(spot) + 1);
        spot.used = this.now();
        spot.parts[this.#part()]++;
      }
      if (context && context !== entry.id) this.#count(context, entry.id, 1);
    }
    this.memory.misses = [...this.memory.misses, false].slice(-20);
    this.last = press;
    this.see(this.windows, this.front); // the window may have been quicker than the answer
    this.save(this.memory);
    return undefined;
  }

  // ---- Files ----

  /** Opens a file with its own app. Which file it was is not remembered, only that its folder was used. */
  async openFile(file, name) {
    this.asking = false;
    this.last = null;
    const press = { source: 'file', entry: { id: `file:${file}`, name }, screen: this.screen, placed: new Set(), at: this.now(), before: new Set(this.windows.map((w) => w.handle)), started: true };
    try {
      await this.desktop.open(press.entry.id);
    } catch (e) {
      this.message = `${name} would not open: ${e.message}`;
      return false;
    }
    this.message = `Opening ${name}`;
    this.memory.misses = [...this.memory.misses, false].slice(-20);
    this.last = press;
    this.see(this.windows, this.front);
    this.save(this.memory);
    return true;
  }

  /** Something was done that `undo` can take back. It resolves to what to say about that. */
  done(message, undo) {
    this.message = message;
    this.asking = false;
    this.last = undo ? { source: 'files', undo } : null;
    if (undo) this.memory.misses = [...this.memory.misses, false].slice(-20);
  }

  useFolder(folder) {
    const f = (this.memory.folders[folder] ??= { score: 0, used: 0 });
    f.score = Math.min(30, this.#decayed(f) + 1);
    f.used = this.now();
    this.save(this.memory);
  }

  /** How much room a folder has earned, like weight() for segments. */
  folderWeight(folder) {
    const f = this.memory.folders[folder];
    return f ? 1 + Math.min(5, this.#decayed(f) / 2) : 1;
  }

  /** The folders used most. As everywhere, twice makes a habit. */
  usualFolders(count) {
    const f = this.memory.folders;
    return Object.keys(f).filter((k) => this.#decayed(f[k]) >= 1.5).sort((a, b) => this.#decayed(f[b]) - this.#decayed(f[a])).slice(0, count);
  }

  sortFolder(folder, sort) {
    (this.memory.folders[folder] ??= { score: 0, used: 0 }).sort = sort;
    this.save(this.memory);
  }

  forgetFolder(folder) {
    delete this.memory.folders[folder];
    this.save(this.memory);
  }

  /** Gives a folder a segment of its own. */
  keepFolder(folder, name) {
    const id = `folder:${folder}`;
    if (this.spot(id)) return;
    const before = [...this.memory.spots];
    const spot = this.#addSpot({ id, name });
    if (!spot) {
      this.message = 'The side column is full. Take something off it first, under What Helm knows';
      return;
    }
    spot.score = 2; // asked for by hand, so it doesn't start as the least used one
    this.save(this.memory);
    this.done(`${name} is on the frame`, async () => {
      this.memory.spots = before;
      return `${name} is off the frame`;
    });
  }

  #count(from, to, by) {
    const after = (this.memory.next[from] ??= {});
    after[to] = (after[to] ?? 0) + by;
    if (after[to] <= 0) delete after[to];
    if (!Object.keys(after).length) delete this.memory.next[from];
  }

  /** Adds a segment at the end. In a full column it takes the place of the least used one, unless all are in use. */
  #addSpot(entry) {
    const spots = this.memory.spots;
    const spot = { id: entry.id, name: entry.name, exe: null, color: spots.length, score: 0, used: this.now(), parts: [0, 0, 0, 0], corrections: {} };
    if (spots.length < this.room) {
      spots.push(spot);
      return spot;
    }
    const weakest = spots.reduce((a, b) => (this.#decayed(b) < this.#decayed(a) ? b : a));
    if (this.#decayed(weakest) >= 2) return undefined;
    spot.color = weakest.color;
    spots[spots.indexOf(weakest)] = spot;
    return spot;
  }

  // ---- No wrong button ----

  get canTakeBack() {
    return !!this.last && !this.asking;
  }

  /** The segment that was wrong, while asking. It can be taken off. */
  get askedSpot() {
    return this.asking ? this.last?.spot : undefined;
  }

  /** Takes the last press back and asks what was meant. */
  async notWhatIMeant() {
    const p = this.last;
    if (!p || this.asking) return;
    if (p.undo) {
      this.last = null;
      this.memory.misses[this.memory.misses.length - 1] = true;
      this.message = await p.undo().catch((e) => `That could not be taken back: ${e.message}`);
      this.save(this.memory);
      return;
    }
    this.asking = true;
    let undone = '';
    if (isSystem(p.entry.id)) {
      if (await this.desktop.stop(p.entry.id)) undone = `${p.entry.name} is called off. `;
    } else if (p.started) {
      // Close only what this press surely opened, and only before there is work in it.
      const opened = this.windows.filter((w) => !p.before.has(w.handle));
      if (opened.length === 1 && this.now() - p.at <= CLOSE_WITHIN) {
        await this.desktop.close(opened[0].handle);
        undone = `${p.entry.name} is closed. `;
      } else if (opened.length) undone = `${p.entry.name} is still open. `;
    }

    if (p.source === 'file') {
      // Files itself opens again, so there is nothing to ask.
      this.neverMind();
      this.message = undone || `${p.entry.name} stays open`;
      this.memory.misses[this.memory.misses.length - 1] = true;
      this.save(this.memory);
      return;
    }

    if (p.added) {
      this.memory.spots = p.added;
      p.spot = undefined;
    } else if (p.spot && p.old) Object.assign(p.spot, p.old);
    if (p.context && p.context !== p.entry.id && !isSystem(p.entry.id)) this.#count(p.context, p.entry.id, p.source === 'next' ? -2 : -1);
    if (this.memory.misses.length) this.memory.misses[this.memory.misses.length - 1] = true;
    this.message = `${undone}What did you want?`;
    this.save(this.memory);
  }

  /** Opens what was meant, and changes the wrong segment once it is clear that it should change. */
  async #answer(wanted) {
    const { source, spot, old, context } = this.last;
    const elsewhere = this.spot(wanted.id);
    if (source !== 'rail' || !spot || elsewhere || isSystem(wanted.id)) {
      if (source === 'next' && context && !isSystem(wanted.id) && context !== wanted.id) this.#count(context, wanted.id, 1);
      return this.#do('find', wanted, elsewhere);
    }

    // One slip should not cost a well-used segment its job.
    const times = (spot.corrections[wanted.id] = (spot.corrections[wanted.id] ?? 0) + 1);
    if (old.score >= 3 && times < 2) {
      await this.#do('find', wanted, undefined, false);
      this.message = `${wanted.name}. If this happens again, the ${spot.name} button becomes ${wanted.name}`;
      return undefined;
    }

    const name = spot.name;
    Object.assign(spot, { id: wanted.id, name: wanted.name, exe: null, score: 0, parts: [0, 0, 0, 0], corrections: {} });
    await this.#do('rail', wanted, spot);
    this.message = `The ${name} button is now ${wanted.name}`;
    return undefined;
  }

  neverMind() {
    this.asking = false;
    this.last = null;
    this.message = '';
  }

  takeOff(id) {
    const spot = this.spot(id);
    if (!spot) return;
    this.memory.spots.splice(this.memory.spots.indexOf(spot), 1);
    this.neverMind();
    this.message = `${spot.name} is off the frame. Find still has it`;
    this.save(this.memory);
  }

  // ---- More than one screen ----

  /** Call before apps get new space. What moves now is moved by Windows, so it teaches nothing. */
  screensChange() {
    this.seen.clear();
  }

  /** Call after screens came or went. Apps that belong on a screen that came back return to it. */
  setScreens(screens) {
    const before = this.screens;
    this.screens = screens;
    if (!this.#connected(this.screen)) this.screen = screens[0]?.id ?? null;
    if (!before.length) return;
    for (const { id } of screens.filter((s) => !before.some((b) => b.id === s.id))) {
      for (const w of this.windows) if (this.memory.homes[w.exe] === id && this.#onlyOne(w)) this.#move(w, id);
    }
  }

  screenName(id) {
    return this.screens.find((s) => s.id === id)?.name ?? 'screen that is not connected';
  }

  /** Where the app in use on a screen can be sent. */
  otherScreen(screen) {
    const i = this.screens.findIndex((s) => s.id === screen);
    return this.screens.length > 1 && i >= 0 ? this.screens[(i + 1) % this.screens.length] : undefined;
  }

  /** Sends the app in use on a screen to the other one, and remembers that it belongs there. */
  async sendOver(screen) {
    const w = this.topOn(screen);
    const to = this.otherScreen(screen);
    if (!w || !to) return;
    this.neverMind();
    this.message = `${w.title} is on the ${to.name}`;
    this.#belongs(w, to.id);
    await this.#move(w, to.id);
  }

  #connected(id) {
    return this.screens.some((s) => s.id === id);
  }

  /** An app with several windows can be on several screens, so it has no one place to learn. */
  #onlyOne(window) {
    return this.windows.filter((w) => w.exe === window.exe).length === 1;
  }

  async #move(window, to) {
    this.sent.set(window.handle, { to, at: this.now() });
    try {
      await this.desktop.move(window.handle, to);
    } catch {
      this.sent.delete(window.handle); // it closed, or Windows would not let go of it
    }
  }

  #belongs(window, screen) {
    if (!this.#onlyOne(window) || this.memory.homes[window.exe] === screen) return;
    this.memory.homes[window.exe] = screen;
    this.message = `${this.appOf(window.exe)} opens on the ${this.screenName(screen)} from now on`;
    this.save(this.memory);
  }

  /** A name for a program: that of its segment, or of its file. */
  appOf(exe) {
    return this.memory.spots.find((s) => s.exe === exe)?.name ?? exe.replace(/\.exe$/, '');
  }

  /** Learns from windows that the user moves to another screen. */
  #watchMoves() {
    const now = this.now();
    for (const h of [...this.seen.keys()]) if (!this.windows.some((w) => w.handle === h)) { this.seen.delete(h); this.sent.delete(h); }
    for (const w of this.windows) {
      const was = this.seen.get(w.handle);
      // Without a screen, screens are coming or going, and it is Windows that moves things.
      if (!w.screen || !was?.screen) this.seen.set(w.handle, { screen: w.screen, since: now });
      else if (was.screen !== w.screen) {
        const sent = this.sent.get(w.handle);
        const byHelm = sent?.to === w.screen && now - sent.at < 5 * SECOND;
        was.screen = w.screen;
        // Apps also move their own windows, but that is right after they open or while they are not in front.
        if (!byHelm && w.handle === this.front && now - was.since > 1.5 * SECOND) this.#belongs(w, w.screen);
      }
    }
  }

  /** Brings what the last press opened to the screen where it belongs, or else to where the press was. */
  #placeOpened() {
    const p = this.last;
    if (this.screens.length < 2 || !p?.started || this.asking || this.now() - p.at > PLACE_WITHIN) return;
    let opened = this.windows.filter((w) => !p.before.has(w.handle));
    if (p.spot?.exe) opened = opened.filter((w) => w.exe === p.spot.exe);
    if (new Set(opened.map((w) => w.exe)).size !== 1) return;
    for (const w of opened) {
      if (!w.screen || p.placed.has(w.handle)) continue;
      p.placed.add(w.handle);
      const home = this.memory.homes[w.exe];
      const to = this.#connected(home) ? home : p.screen;
      if (to && to !== w.screen) this.#move(w, to);
    }
  }

  // ---- What Helm knows ----

  forgetHome(exe) {
    delete this.memory.homes[exe];
    this.save(this.memory);
  }


  forgetWord(word) {
    delete this.memory.words[word];
    this.save(this.memory);
  }

  forgetNext(from, to) {
    this.#count(from, to, -Infinity);
    this.save(this.memory);
  }

  forgetEverything() {
    const { side, palette, text, frames } = this.memory;
    this.memory = { ...emptyMemory(), side, palette, text, frames };
    this.firstDay = true;
    this.neverMind();
    this.setApps(this.entries.filter((e) => !isSystem(e.id)));
    this.save(this.memory);
    this.message = 'Everything Helm had learned is gone';
  }

  change(settings) {
    Object.assign(this.memory, settings);
    this.save(this.memory);
  }

  // ---- Keeping up with the PC ----

  /** Call when the open windows or the front window change. */
  see(windows, front) {
    this.windows = windows;
    this.front = front;
    this.#watchMoves();
    this.#learnProgram();
    this.#placeOpened();
  }

  /** Learns which program an app is, from the window it opened. */
  #learnProgram() {
    const { windows, front, last: p } = this;
    if (!p?.started || !p.spot || p.spot.exe || this.asking || this.now() - p.at > LEARN_WITHIN) return;

    let exes = [...new Set(windows.filter((w) => !p.before.has(w.handle)).map((w) => w.exe))];
    if (!exes.length && this.now() - p.at > 3 * SECOND) {
      // Some apps only bring up the window they already have.
      const w = windows.find((x) => x.handle === front);
      const name = normal(p.spot.name).replaceAll(' ', '');
      if (w && (w.title.toLowerCase().includes(p.spot.name.toLowerCase()) || name.includes(w.exe.replace(/\.exe$/, '')))) exes = [w.exe];
    }
    if (exes.length !== 1) return;
    p.spot.exe = exes[0];
    this.save(this.memory);
  }
}
