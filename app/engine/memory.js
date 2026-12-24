import fs from 'node:fs';
import path from 'node:path';

/** Everything Helm knows about its user. This is the whole of what gets saved. */
export const emptyMemory = () => ({
  version: 2,
  spots: [], // the side column: { id, name, exe, color, score, used, parts, corrections }
  next: {}, // what was opened after what, and how often
  words: {}, // words typed in Find, and what was picked for them
  homes: {}, // the screen each program was moved to, for PCs with more than one
  folders: {}, // folders where something was opened or put: { score, used }, and how each is sorted: { sort }
  hidden: false, // whether Files shows hidden files
  frames: {}, // screens where the frame was opened ('full') or cleared ('slim') by hand
  misses: [], // the last 20 presses, true where the press was wrong
  side: 'left',
  palette: 'galaxy',
  text: 0,
});

/** Keeps the memory in one readable file on this PC. */
export class MemoryFile {
  constructor(file) {
    this.file = file;
  }

  /** The saved memory, or null on the first day. */
  load() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    try {
      const saved = JSON.parse(text);
      if (!Array.isArray(saved?.spots)) throw new SyntaxError('no side column');
      return { ...emptyMemory(), ...saved };
    } catch {
      // Keep a file that can't be read, since it may only need a small repair by hand.
      fs.renameSync(this.file, `${this.file}.unreadable`);
      return null;
    }
  }

  save(memory) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(memory, null, 2));
    fs.renameSync(`${this.file}.new`, this.file);
  }
}
