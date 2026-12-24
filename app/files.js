// What Files does: looks into folders, and copies, moves, renames and deletes. Nothing is ever overwritten, what is
// deleted goes to the Recycle Bin, and the last thing done can be taken back.

import fs from 'node:fs/promises';
import path from 'node:path';

const SHOWN = 300;
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  name: (a, b) => order.compare(a.name, b.name),
  newest: (a, b) => b.changed - a.changed,
  largest: (a, b) => b.size - a.size,
};
const REASONS = { EACCES: 'Windows does not allow it', EPERM: 'Windows does not allow it, or a program is using it', EBUSY: 'a program is using it', ENOENT: 'it is not there any more', ENOSPC: 'the disk is full', EROFS: 'the disk can only be read', EINVAL: 'Windows does not allow it there' };

const reason = (e) => REASONS[e.code] ?? e.message.replace(/ ?\(os error \d+\)$/, '').replace(/\.$/, '');
const exists = (file) => fs.lstat(file).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });
const count = (list) => (list.length === 1 ? path.basename(list[0]) : `${list.length} items`);

/** A name in the folder that nothing has yet: "a.txt", then "a (2).txt". */
async function free(folder, name) {
  const { name: stem, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const file = path.join(folder, n === 1 ? name : `${stem} (${n})${ext}`);
    if (!(await exists(file))) return file;
  }
}

/** Why Windows would refuse a name, or nothing. */
export function badName(name) {
  if (!name.trim()) return 'A name needs at least one letter';
  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) return 'A name can’t have any of < > : " / \\ | ? *';
  if (/[. ]$/.test(name)) return 'A name can’t end with a period or a space';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return 'Windows keeps that name for itself';
  return undefined;
}

async function copy(from, folder) {
  if (within(folder, from)) throw new Error('a folder can’t go inside itself');
  const to = await free(folder, path.basename(from));
  try {
    await fs.cp(from, to, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true, verbatimSymlinks: true });
  } catch (e) {
    // Half a copy looks like a whole one, so it doesn't stay.
    if (!/EEXIST/.test(e.code)) await fs.rm(to, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  return to;
}

async function move(from, folder, name = path.basename(from)) {
  if (within(folder, from)) throw new Error('a folder can’t go inside itself');
  const to = await free(folder, name);
  try {
    await fs.rename(from, to);
    return to;
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
  }
  // To another disk. The original only goes once the copy is whole.
  const there = await copy(from, folder);
  await fs.rm(from, { recursive: true }).catch(() => { throw new Error('the copy is there, but the original would not go away'); });
  return there;
}

/** Whether a folder is `outer`, or somewhere inside it. */
function within(folder, outer) {
  const way = path.relative(outer, folder);
  return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
}

export class Files {
  /**
   * @param pc { list(folder), trash(file), restore(file) }, each returning a promise
   * @param places () => promise of [{ name, path, note }], the first being where to start
   * @param changed called when there is something new to draw
   */
  constructor({ pc, engine, places, changed }) {
    Object.assign(this, { pc, engine, findPlaces: places, changed });
    this.places = [];
    this.folder = null;
    this.entries = [];
    this.trouble = '';
    this.query = '';
    this.marked = new Set();
    this.held = null; // { how: 'copy' | 'move', files }
    this.shown = SHOWN;
    this.busy = null; // the promise of what is being done
    this.looking = 0;
    this.stamp = 0;
  }

  /** Shows a folder, or without one the last folder, or else the one used most. */
  async open(folder) {
    this.places = await this.findPlaces();
    await this.go(folder ?? this.folder ?? this.engine.usualFolders(1)[0] ?? this.places[0].path);
  }

  async go(folder) {
    if (folder !== this.folder) {
      Object.assign(this, { folder, entries: [], query: '', shown: SHOWN, trouble: '' });
      this.marked.clear();
    }
    await this.look();
  }

  up() {
    const above = path.dirname(this.folder);
    return above === this.folder ? undefined : this.go(above);
  }

  /** Reads the folder again. */
  async look() {
    const { folder } = this;
    const turn = ++this.looking;
    let entries = [];
    let trouble = '';
    const stamp = await this.#stamp();
    try {
      entries = await this.pc.list(folder);
    } catch (e) {
      trouble = reason(e);
    }
    if (turn !== this.looking) return; // a later look has the say
    Object.assign(this, { entries: entries.map((e) => ({ ...e, path: path.join(folder, e.name) })), trouble, stamp });
    const there = new Set(this.entries.map((e) => e.path));
    for (const file of this.marked) if (!there.has(file)) this.marked.delete(file);
    this.changed();
  }

  #stamp() {
    return fs.stat(this.folder).then((s) => s.mtimeMs, () => 0);
  }

  /** Looks again only if something came, went or changed its name. */
  async glance() {
    if (this.folder && !this.busy && (await this.#stamp()) !== this.stamp) await this.look();
  }

  get sort() {
    return this.engine.memory.folders[this.folder]?.sort ?? 'name';
  }

  /** What the folder shows now, in order. */
  found() {
    const q = this.query.trim().toLowerCase();
    return this.entries
      .filter((e) => (this.engine.memory.hidden || !e.hidden) && e.name.toLowerCase().includes(q))
      .sort((a, b) => b.folder - a.folder || SORTS[this.sort](a, b) || SORTS.name(a, b));
  }

  view() {
    if (!this.folder) return null;
    const found = this.found();
    const crumbs = [];
    for (let at = this.folder; ; at = path.dirname(at)) {
      crumbs.unshift({ name: this.nameOf(at), path: at });
      if (at === path.dirname(at)) break;
    }
    const known = new Set(this.places.map((p) => p.path));
    const usual = this.engine.usualFolders(8).filter((f) => !known.has(f)).slice(0, 4).map((f) => ({ name: this.nameOf(f), path: f }));
    return {
      folder: this.folder, crumbs, trouble: this.trouble, query: this.query, sort: this.sort, hidden: this.engine.memory.hidden,
      places: [...this.places, ...usual].map((p) => ({ ...p, weight: this.engine.folderWeight(p.path) })),
      entries: found.slice(0, this.shown).map(({ name, path: p, folder, size, changed }) => ({ name, path: p, folder, size, changed, marked: this.marked.has(p) })),
      count: found.length, all: this.entries.length, marked: this.marked.size,
      oneFile: this.marked.size === 1 && !this.entries.find((e) => this.marked.has(e.path))?.folder,
      held: this.held && { how: this.held.how, what: count(this.held.files) },
      busy: !!this.busy, kept: !!this.engine.spot(`folder:${this.folder}`),
    };
  }

  nameOf(folder) {
    const root = path.parse(folder).root;
    if (folder !== root) return path.basename(folder);
    return /^[a-z]:/i.test(root) ? `Drive ${root[0].toUpperCase()}` : root;
  }

  // ---- Presses ----

  type(query) {
    this.query = query;
    this.shown = SHOWN;
  }

  more() {
    this.shown += SHOWN;
  }

  mark(file) {
    if (!this.marked.delete(file)) this.marked.add(file);
  }

  markAll() {
    for (const e of this.found()) this.marked.add(e.path);
  }

  unmark() {
    this.marked.clear();
  }

  sortBy(sort) {
    if (SORTS[sort]) this.engine.sortFolder(this.folder, sort);
  }

  hold(how) {
    if (this.marked.size) this.held = { how, files: [...this.marked] };
    this.marked.clear();
  }

  letGo() {
    this.held = null;
  }

  keep() {
    this.engine.keepFolder(this.folder, this.nameOf(this.folder));
  }

  /** One thing at a time. A newer press than this one keeps its right to be taken back. */
  async #do(doing, work) {
    if (this.busy) {
      this.engine.message = 'Files is still busy with the last thing you asked';
      return;
    }
    const last = this.engine.last;
    this.engine.message = doing;
    this.busy = work();
    this.changed();
    try {
      const { message, undo } = await this.busy;
      if (this.engine.last === last) this.engine.done(message, undo && (() => this.#undo(undo)));
      else this.engine.message = message;
    } catch (e) {
      this.engine.message = e.message;
    } finally {
      this.busy = null;
    }
    await this.look();
  }

  async #undo(undo) {
    if (this.busy) throw new Error('Files is still busy');
    this.busy = undo();
    try {
      return await this.busy;
    } catch (e) {
      throw new Error(reason(e));
    } finally {
      this.busy = null;
      await this.look();
    }
  }

  /** Does something with each file, up to the first that fails, and tells how far it came. */
  async #each(files, done, one) {
    const results = [];
    for (const file of files) {
      try {
        results.push([file, await one(file)]);
      } catch (e) {
        const text = `${path.basename(file)} is not ${done}: ${reason(e)}`;
        if (!results.length) throw new Error(text);
        return { results, trouble: `. ${text}` };
      }
    }
    return { results, trouble: '' };
  }

  async put() {
    if (!this.held) return;
    const { how, files } = this.held;
    const into = this.folder;
    this.held = null;
    await this.#do(`${how === 'copy' ? 'Copying' : 'Moving'} ${count(files)}`, async () => {
      const done = how === 'copy' ? 'copied' : 'moved';
      // Moving something to where it already is would only give it another name.
      const todo = how === 'copy' ? files : files.filter((f) => path.dirname(f) !== into);
      if (!todo.length) return { message: 'It is already here' };
      const { results, trouble } = await this.#each(todo, done, (f) => (how === 'copy' ? copy(f, into) : move(f, into)));
      this.engine.useFolder(into);
      return {
        message: `${count(results.map(([f]) => f))} ${done} to ${this.nameOf(into)}${trouble}`,
        undo: async () => {
          for (const [from, to] of results.toReversed()) {
            if (how === 'copy') await this.pc.trash(to);
            else await move(to, path.dirname(from), path.basename(from));
          }
          return how === 'copy' ? 'The copy is in the Recycle Bin' : `${count(results.map(([f]) => f))} moved back`;
        },
      };
    });
  }

  async trash() {
    const files = [...this.marked];
    if (!files.length) return;
    await this.#do(`Deleting ${count(files)}`, async () => {
      const { results, trouble } = await this.#each(files, 'deleted', (f) => this.pc.trash(f));
      const gone = results.map(([f]) => f);
      return {
        message: `${count(gone)} moved to the Recycle Bin${trouble}`,
        undo: async () => {
          for (const f of gone) await this.pc.restore(f, await free(path.dirname(f), path.basename(f)));
          return `${count(gone)} came back from the Recycle Bin`;
        },
      };
    });
  }

  async rename(file, name) {
    const bad = badName(name);
    if (bad) {
      this.engine.message = bad;
      return;
    }
    const to = path.join(path.dirname(file), name);
    if (to === file) return;
    await this.#do(`Renaming ${path.basename(file)}`, async () => {
      // Only changing capitals finds the file itself under the new name.
      const itself = to.toLowerCase() === file.toLowerCase() && (await this.#same(file, to));
      if (!itself && (await exists(to))) throw new Error(`There is already something called ${name} here`);
      await this.#each([file], 'renamed', () => fs.rename(file, to));
      this.marked.delete(file);
      return {
        message: `${path.basename(file)} is now ${name}`,
        undo: async () => {
          if (!itself && (await exists(file))) throw new Error(`something else is called ${path.basename(file)} now`);
          await fs.rename(to, file);
          return `${path.basename(file)} has its name back`;
        },
      };
    });
  }

  async #same(a, b) {
    const [x, y] = await Promise.all([a, b].map((f) => fs.stat(f, { bigint: true }).catch(() => null)));
    return !!x && !!y && x.ino === y.ino && x.dev === y.dev;
  }

  async newFolder(name) {
    const bad = badName(name);
    if (bad) {
      this.engine.message = bad;
      return;
    }
    const folder = path.join(this.folder, name);
    await this.#do('Making a folder', async () => {
      if (await exists(folder)) throw new Error(`There is already something called ${name} here`);
      await this.#each([folder], 'made', () => fs.mkdir(folder));
      return {
        message: `${name} is made`,
        undo: async () => {
          await fs.rmdir(folder).catch((e) => { throw e.code === 'ENOTEMPTY' ? new Error('there is something in it now') : e; });
          return `${name} is gone again`;
        },
      };
    });
  }
}
