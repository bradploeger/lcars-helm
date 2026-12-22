// Talks to the PC. On Windows that is the helm-native program; anywhere else a pretend PC to try Helm on.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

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
}

const PRETEND = ['Android Studio', 'Calculator', 'Calendar', 'File Explorer', 'Firefox', 'Inkscape', 'Microsoft Edge', 'Notepad', 'Paint', 'Photos', 'Settings', 'Spotify', 'Terminal', 'Thunderbird', 'Visual Studio Code'];

export class PretendDesktop extends EventEmitter {
  #windows = [];
  #screens = [];
  #count = 0;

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
    if (!id.startsWith('app:')) return;
    this.#windows.unshift({ handle: ++this.#count, title: id.slice(4), exe: `${id.slice(4).toLowerCase()}.exe`, screen: this.#screens[0], small: false });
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

  async end() {}
}
