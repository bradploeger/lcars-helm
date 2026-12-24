// Gets a file back out of the Recycle Bin of Windows.
//
// The bin of each disk holds two files for everything deleted: $R... is the thing itself, and $I... tells where it was.

import fs from 'node:fs/promises';
import path from 'node:path';

/** Reads a $I file: a version, the size, when it was deleted, and where it was. */
export function readNote(data) {
  const text = data.readBigInt64LE(0) === 2n ? data.subarray(28, 28 + data.readUInt32LE(24) * 2) : data.subarray(24);
  return { deleted: data.readBigInt64LE(16), from: text.toString('utf16le').split('\0')[0] };
}

/** Puts what was last deleted from `file` back, as `to`. */
export async function restore(file, to, bin = path.join(path.parse(file).root, '$Recycle.Bin')) {
  let latest;
  // Everyone who uses this PC has a folder in there. The ones of others can't be read.
  for (const user of await fs.readdir(bin).catch(() => [])) {
    for (const name of await fs.readdir(path.join(bin, user)).catch(() => [])) {
      if (!name.startsWith('$I')) continue;
      try {
        const note = readNote(await fs.readFile(path.join(bin, user, name)));
        if (note.from.toLowerCase() === file.toLowerCase() && !(latest?.deleted > note.deleted)) latest = { ...note, folder: path.join(bin, user), name };
      } catch {} // not for us to understand
    }
  }
  if (!latest) throw new Error('look for it in the Recycle Bin');
  await fs.rename(path.join(latest.folder, latest.name.replace('$I', '$R')), to);
  await fs.rm(path.join(latest.folder, latest.name), { force: true });
}
