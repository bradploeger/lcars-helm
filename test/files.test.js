import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../app/engine/engine.js';
import { Files, badName } from '../app/files.js';
import { readNote, restore } from '../app/recycle.js';

/** Real files in a folder that goes away, and a bin that is only a list. */
async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-files-'));
  const at = (...p) => path.join(home, ...p);
  fs.mkdirSync(at('Documents', 'Old'), { recursive: true });
  for (const [name, text] of [['a.txt', 'one'], ['b2.txt', 'two!'], ['b10.txt', 'three'], ['.secret', '']]) fs.writeFileSync(at('Documents', name), text);
  const bin = new Map();
  const pc = {
    list: async (folder) => fs.readdirSync(folder).map((name) => { const s = fs.statSync(path.join(folder, name)); return { name, folder: s.isDirectory(), size: s.size, changed: s.mtimeMs, hidden: name.startsWith('.') }; }),
    trash: async (f) => { const to = `${home}-bin${bin.size}`; fs.renameSync(f, to); bin.set(f, to); },
    restore: async (f, to) => fs.renameSync(bin.get(f), to),
  };
  const engine = new Engine({ desktop: { open: async () => {} }, memory: null, save: () => {} });
  engine.setApps([]);
  const files = new Files({ pc, engine, places: async () => [{ name: 'Home', path: home }], changed: () => {} });
  await files.open(at('Documents'));
  return { engine, files, at, names: () => files.found().map((e) => e.name), has: (...p) => fs.existsSync(at(...p)), read: (...p) => fs.readFileSync(at(...p), 'utf8') };
}

test('a folder shows folders first and numbers in order, without what is hidden', async () => {
  const { files, engine, names } = await setup();
  assert.deepEqual(names(), ['Old', 'a.txt', 'b2.txt', 'b10.txt']);
  files.sortBy('largest');
  assert.deepEqual(names(), ['Old', 'b10.txt', 'b2.txt', 'a.txt']);
  files.type('B1');
  assert.deepEqual(names(), ['b10.txt']);
  files.type('');
  engine.change({ hidden: true });
  assert.ok(names().includes('.secret'));
});

test('copying never overwrites, and can be taken back', async () => {
  const { files, engine, at, has, read } = await setup();
  fs.writeFileSync(at('Documents', 'Old', 'a.txt'), 'older');
  files.mark(at('Documents', 'a.txt'));
  files.hold('copy');
  await files.go(at('Documents', 'Old'));
  await files.put();
  assert.equal(read('Documents', 'Old', 'a.txt'), 'older');
  assert.equal(read('Documents', 'Old', 'a (2).txt'), 'one');
  assert.match(engine.message, /a\.txt copied to Old/);
  await engine.notWhatIMeant();
  assert.ok(!has('Documents', 'Old', 'a (2).txt') && has('Documents', 'a.txt') && has('Documents', 'Old', 'a.txt'));
});

test('moving can be taken back, and a folder can not go into itself', async () => {
  const { files, engine, at, has } = await setup();
  files.markAll();
  files.hold('move');
  await files.go(at('Documents', 'Old'));
  await files.put(); // the folder comes first and fails, so nothing else moves
  assert.match(engine.message, /inside itself/);
  assert.ok(has('Documents', 'a.txt'));
  await files.go(at('Documents'));
  files.mark(at('Documents', 'a.txt'));
  files.mark(at('Documents', 'b2.txt'));
  files.hold('move');
  await files.go(at('Documents', 'Old'));
  await files.put();
  assert.ok(has('Documents', 'Old', 'a.txt') && !has('Documents', 'a.txt'));
  await engine.notWhatIMeant();
  assert.ok(!has('Documents', 'Old', 'a.txt') && has('Documents', 'a.txt') && has('Documents', 'b2.txt'));
});

test('a rename keeps out of the way of other files, and can be taken back', async () => {
  const { files, engine, at, has, read } = await setup();
  await files.rename(at('Documents', 'a.txt'), 'b2.txt');
  assert.match(engine.message, /already something/);
  assert.equal(read('Documents', 'b2.txt'), 'two!');
  await files.rename(at('Documents', 'a.txt'), 'A.txt');
  assert.ok(fs.readdirSync(at('Documents')).includes('A.txt'));
  await engine.notWhatIMeant();
  assert.ok(fs.readdirSync(at('Documents')).includes('a.txt'));
  for (const bad of ['', 'a:b', 'a/b', 'a.', 'con.txt']) assert.ok(badName(bad), bad);
  assert.equal(badName('con man.txt'), undefined);
  await files.newFolder('New');
  assert.ok(has('Documents', 'New'));
  await engine.notWhatIMeant();
  assert.ok(!has('Documents', 'New'));
});

test('deleting goes to the bin and comes back', async () => {
  const { files, engine, at, read, has } = await setup();
  files.mark(at('Documents', 'a.txt'));
  await files.trash();
  assert.ok(!has('Documents', 'a.txt'));
  await engine.notWhatIMeant();
  assert.equal(read('Documents', 'a.txt'), 'one');
});

test('a press during a long copy keeps its right to be taken back', async () => {
  const { files, engine, at } = await setup();
  files.mark(at('Documents', 'a.txt'));
  files.hold('copy');
  const copying = files.put();
  await engine.pick('helm:files');
  const press = engine.last;
  await copying;
  assert.equal(engine.last, press);
});

test('Files is on the frame from the start, and joins an older column that has room', async () => {
  const { engine } = await setup();
  assert.ok(engine.spot('helm:files'));
  await engine.pressSpot('helm:files');
  assert.equal(engine.page, 'helm:files');
  const old = new Engine({ desktop: {}, memory: { ...engine.memory, version: 1, spots: [] }, save: () => {} });
  old.setApps([]);
  assert.ok(old.spot('helm:files'));
});

test('a folder where files are opened gets more room, and can be kept on the frame', async () => {
  const { files, engine, at } = await setup();
  const folder = at('Documents');
  await engine.openFile(at('Documents', 'a.txt'), 'a.txt');
  engine.useFolder(folder);
  assert.deepEqual(engine.usualFolders(4), []);
  engine.useFolder(folder);
  assert.deepEqual(engine.usualFolders(4), [folder]);
  assert.ok(engine.folderWeight(folder) > 1);
  files.keep();
  await engine.pressSpot(`folder:${folder}`);
  assert.equal(engine.page, `folder:${folder}`);
});

test('taking back a file closes the window it opened', async () => {
  const { engine } = await setup();
  const closed = [];
  engine.desktop.close = async (h) => closed.push(h);
  await engine.openFile('x', 'x');
  engine.see([{ handle: 7, title: 'x', exe: 'notepad.exe' }], 7);
  assert.equal(engine.spot('helm:files').exe, null); // the app is not what Files is
  await engine.notWhatIMeant();
  assert.deepEqual([closed, engine.asking], [[7], false]);
});

test('the notes of the Recycle Bin of Windows are understood', async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-bin-'));
  fs.mkdirSync(path.join(bin, 'S-1'));
  const note = (from, time) => {
    const head = Buffer.alloc(28);
    head.writeBigInt64LE(2n, 0);
    head.writeBigInt64LE(BigInt(time), 16);
    head.writeUInt32LE(from.length + 1, 24);
    return Buffer.concat([head, Buffer.from(`${from}\0`, 'utf16le')]);
  };
  assert.deepEqual(readNote(note('C:\\ä.txt', 5)), { deleted: 5n, from: 'C:\\ä.txt' });
  for (const [id, time] of [['AAA', 1], ['BBB', 2]]) {
    fs.writeFileSync(path.join(bin, 'S-1', `$I${id}.txt`), note('C:\\a.txt', time));
    fs.writeFileSync(path.join(bin, 'S-1', `$R${id}.txt`), id);
  }
  const to = path.join(bin, 'back.txt');
  await restore('c:\\A.txt', to, bin);
  assert.equal(fs.readFileSync(to, 'utf8'), 'BBB');
  assert.deepEqual(fs.readdirSync(path.join(bin, 'S-1')).sort(), ['$IAAA.txt', '$RAAA.txt']);
  await assert.rejects(restore('C:\\other.txt', to, bin), /look for it/);
});
