// Talks to the PC. On Windows that is the helm-native program; anywhere else a pretend PC to try Helm on.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { shell } from 'electron';
import { restore } from './recycle.js';

/** Events: state { windows, front, battery }, key, problem { text }, gone. */
export class WindowsDesktop extends EventEmitter {
  #program;
  #waiting = new Map();
  #count = 0;

  constructor(file) {
    super();
    // Detached, since Windows would otherwise end it together with a Helm that crashes, before it can put things back.
    this.#program = spawn(file, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: true });
    this.#program.on('error', (e) => this.#end(e));
    this.#program.on('exit', () => this.#end(new Error('helm-native stopped')));
    this.#program.stdin.on('error', () => {});
    readline.createInterface({ input: this.#program.stdout }).on('line', (line) => {
      const m = JSON.parse(line);
      if (m.event) return this.emit(m.event, m);
      const answer = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      return m.error ? answer?.reject(new Error(m.error)) : answer?.resolve(m.value);
    });
  }

  #end(error) {
    if (!this.#program) return;
    this.#program = undefined;
    for (const { reject } of this.#waiting.values()) reject(error);
    this.#waiting.clear();
    this.emit('gone', error);
  }

  ask(what, details = {}) {
    if (!this.#program) return Promise.reject(new Error('helm-native stopped'));
    const id = ++this.#count;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#program.stdin.write(`${JSON.stringify({ id, do: what, ...details })}\n`);
    });
  }

  /** Lets helm-native put the taskbar back and finish. */
  end() {
    const program = this.#program;
    this.#program = undefined;
    if (!program) return Promise.resolve();
    return new Promise((done) => {
      program.on('exit', done);
      program.stdin.end();
    });
  }

  open(entry) { return this.ask('open', { entry }); }
  stop(entry) { return this.ask('stop', { entry }); }
  show(window) { return this.ask('show', { window }); }
  close(window) { return this.ask('close', { window }); }
  move(window, screen) { return this.ask('move', { window, screen }); }

  /** What is in a folder: { name, folder, size, changed, hidden }. */
  list(folder) { return this.ask('list', { folder }); }
  /** To the Recycle Bin. On a disk without one this fails, and the file stays. */
  trash(file) { return shell.trashItem(file); }
  restore(file, to) { return restore(file, to); }
}

const PRETEND = ['Android Studio', 'Calculator', 'Calendar', 'File Explorer', 'Firefox', 'Inkscape', 'Microsoft Edge', 'Notepad', 'Paint', 'Photos', 'Settings', 'Spotify', 'Terminal', 'Thunderbird', 'Visual Studio Code'];

export class PretendDesktop extends EventEmitter {
  #windows = [];
  #screens = [];
  #count = 0;
  #bin = new Map(); // where something was to where it is now

  #tell() {
    this.emit('state', { windows: this.#windows.map((w) => ({ ...w })), front: this.#windows[0]?.handle ?? 0, battery: 82 });
  }

  async ask(what, details) {
    if (what === 'space') {
      // Like Windows, bring everything from a screen that is gone to the main one.
      this.#screens = details.spaces.map((s) => s.screen);
      for (const w of this.#windows) if (!this.#screens.includes(w.screen)) w.screen = this.#screens[0];
      this.#tell();
    }
    if (what === 'hello') {
      setTimeout(() => this.#tell());
      return { explorer: true, installed: false };
    }
    return what === 'apps' ? PRETEND.map((name) => ({ id: `app:${name}`, name })) : null;
  }

  async open(id) {
    const name = id.startsWith('app:') ? id.slice(4) : id.startsWith('file:') ? 'Notepad' : '';
    if (!name) return;
    this.#windows.unshift({ handle: ++this.#count, title: id.startsWith('file:') ? path.basename(id) : name, exe: `${name.toLowerCase()}.exe`, screen: this.#screens[0], small: false });
    this.#tell();
  }

  async stop() { return true; }

  async show(handle) {
    this.#windows.sort((a, b) => (b.handle === handle) - (a.handle === handle));
    this.#tell();
  }

  async close(handle) {
    this.#windows = this.#windows.filter((w) => w.handle !== handle);
    this.#tell();
  }

  async move(handle, screen) {
    const w = this.#windows.find((x) => x.handle === handle);
    if (w) w.screen = screen;
    this.#tell();
  }

  async list(folder) {
    const names = await fs.readdir(folder);
    const all = await Promise.all(names.map(async (name) => {
      const s = await fs.stat(path.join(folder, name)).catch(() => null);
      return s && { name, folder: s.isDirectory(), size: s.isDirectory() ? 0 : s.size, changed: s.mtimeMs, hidden: name.startsWith('.') };
    }));
    return all.filter(Boolean);
  }

  async trash(file) {
    const to = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'helm-bin-')), path.basename(file));
    await fs.rename(file, to);
    this.#bin.set(file, to);
  }

  async restore(file, to) {
    await fs.rename(this.#bin.get(file), to);
  }

  async end() {}
}
