import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../app/engine/engine.js';
import { emptyMemory, MemoryFile } from '../app/engine/memory.js';
import { screenNames, viewer } from '../app/engine/layout.js';

const APPS = ['Firefox', 'Notepad', 'File Explorer', 'Settings', 'Paint', 'Android Studio', 'Android Device Manager', 'Thunderbird'].map((name) => ({ id: `app:${name}`, name }));

/** A pretend PC. Opening an app gives it a window. */
function setup({ memory = null, room = 9 } = {}) {
  const pc = { log: [], windows: [], handle: 1, time: new Date(2026, 11, 21, 21).getTime() };
  const desktop = {
    async open(id) {
      if (id === 'app:Paint' && pc.broken) throw new Error('not found');
      pc.log.push(`open ${id}`);
      if (id.startsWith('app:')) {
        const name = id.slice(4);
        pc.windows.unshift({ handle: pc.handle++, title: `${name} window`, exe: `${name.toLowerCase().replaceAll(' ', '')}.exe`, screen: pc.opensOn });
      }
    },
    async stop(id) { pc.log.push(`stop ${id}`); return id === 'sys:shutdown'; },
    async show(h) { pc.log.push(`show ${h}`); pc.windows.sort((a, b) => (b.handle === h) - (a.handle === h)); },
    async move(h, screen) { pc.log.push(`move ${h} ${screen}`); pc.windows.find((w) => w.handle === h).screen = screen; },
    async close(h) { pc.log.push(`close ${h}`); pc.windows = pc.windows.filter((w) => w.handle !== h); },
  };
  const engine = new Engine({ desktop, memory, save: () => {}, now: () => pc.time });
  engine.room = room;
  engine.setApps(APPS);
  pc.look = () => engine.see([...pc.windows], pc.windows[0]?.handle ?? 0);
  pc.press = async (name) => { await engine.pressSpot(`app:${name}`); pc.look(); };
  pc.pick = async (name, q) => { await engine.pick(`app:${name}`, q); pc.look(); };
  return { engine, pc };
}
const names = (engine) => engine.memory.spots.map((s) => s.name);

test('the first day is plain: everyday apps, all the same size', () => {
  const { engine } = setup();
  assert.deepEqual(names(engine), ['Firefox', 'Thunderbird', 'File Explorer', 'Notepad', 'Settings']);
  assert.equal(new Set(engine.memory.spots.map((s) => engine.weight(s))).size, 1);
});

test('use makes a segment larger and never moves it', async () => {
  const { engine, pc } = setup();
  const before = names(engine);
  await pc.press('Notepad');
  assert.ok(engine.weight(engine.spot('app:Notepad')) > engine.weight(engine.spot('app:Firefox')));
  assert.deepEqual(names(engine), before);
});

test('a segment left alone shrinks again', async () => {
  const { engine, pc } = setup();
  for (let i = 0; i < 6; i++) await pc.press('Notepad');
  const big = engine.weight(engine.spot('app:Notepad'));
  pc.time += 60 * 86400e3;
  assert.ok(engine.weight(engine.spot('app:Notepad')) < big / 2);
});

test('an app that is open is shown, not started twice', async () => {
  const { engine, pc } = setup();
  await pc.press('Notepad');
  assert.equal(engine.current.name, 'Notepad');
  await pc.press('Firefox');
  await pc.press('Notepad');
  assert.deepEqual(pc.log, ['open app:Notepad', 'open app:Firefox', 'show 1']);
});

test('what comes next is offered once it is a habit', async () => {
  const { engine, pc } = setup();
  await pc.press('Notepad');
  await pc.press('Firefox');
  await pc.press('Notepad');
  assert.deepEqual(engine.next(4), []);
  await pc.press('Firefox');
  await pc.press('Notepad');
  assert.deepEqual(engine.next(4).map((e) => e.name), ['Firefox']);
});

test('a wrong press on a new segment is undone and changes the segment', async () => {
  const { engine, pc } = setup();
  await pc.press('Notepad');
  await engine.notWhatIMeant();
  pc.look();
  assert.equal(pc.log.at(-1), 'close 1');
  assert.equal(engine.spot('app:Notepad').score, 0);
  await pc.pick('Paint');
  assert.deepEqual(names(engine), ['Firefox', 'Thunderbird', 'File Explorer', 'Paint', 'Settings']);
  assert.match(engine.message, /Notepad button is now Paint/);
});

test('a well-used segment only changes after the same slip twice', async () => {
  const { engine, pc } = setup();
  for (let i = 0; i < 5; i++) await pc.press('Notepad');
  await engine.notWhatIMeant();
  await pc.pick('Paint');
  assert.ok(engine.spot('app:Notepad'));
  assert.ok(!engine.spot('app:Paint'));
  await pc.press('Notepad');
  await engine.notWhatIMeant();
  await pc.pick('Paint');
  assert.ok(engine.spot('app:Paint'));
  assert.ok(!engine.spot('app:Notepad'));
});

test('meaning another segment changes neither of them', async () => {
  const { engine, pc } = setup();
  const before = names(engine);
  await pc.press('Notepad');
  await engine.notWhatIMeant();
  await pc.pick('Firefox');
  assert.deepEqual(names(engine), before);
});

test('a window that was already there is never closed', async () => {
  const { engine, pc } = setup();
  await pc.press('Notepad');
  await pc.press('Firefox');
  await pc.press('Notepad');
  await engine.notWhatIMeant();
  assert.ok(!pc.log.some((l) => l.startsWith('close')));
});

test('a window that has been open a while is not closed', async () => {
  const { engine, pc } = setup();
  await pc.press('Notepad');
  pc.time += 31e3;
  await engine.notWhatIMeant();
  assert.ok(!pc.log.some((l) => l.startsWith('close')));
  assert.match(engine.message, /still open/);
});

test('shutting down can be called off, and earns no segment', async () => {
  const { engine, pc } = setup();
  await engine.pick('sys:shutdown');
  assert.match(engine.message, /20 seconds/);
  await engine.notWhatIMeant();
  assert.equal(pc.log.at(-1), 'stop sys:shutdown');
  assert.equal(engine.memory.spots.length, 5);
});

test('an app that will not open says so and learns nothing', async () => {
  const { engine, pc } = setup();
  pc.broken = true;
  await engine.pick('app:Paint');
  assert.match(engine.message, /would not open: not found/);
  assert.equal(engine.spot('app:Paint'), undefined);
  assert.equal(engine.canTakeBack, false);
});

test('a full column gives up its least used segment, and gets it back on undo', async () => {
  const { engine, pc } = setup({ room: 5 });
  await pc.press('Firefox');
  await pc.pick('Paint');
  assert.equal(engine.memory.spots.length, 5);
  assert.ok(engine.spot('app:Paint') && !engine.spot('app:Thunderbird'));
  await engine.notWhatIMeant();
  assert.ok(engine.spot('app:Thunderbird') && !engine.spot('app:Paint'));
});

test('Find lights only the keys that lead somewhere, and learns words', async () => {
  const { engine, pc } = setup();
  assert.deepEqual(engine.find('andr').map((e) => e.name), ['Android Device Manager', 'Android Studio']);
  assert.deepEqual(engine.nextKeys('android '), ['d', 'm', 's']);
  assert.deepEqual(engine.nextKeys('zz'), []);
  await pc.pick('Android Studio', 'and');
  assert.equal(engine.find('and')[0].name, 'Android Studio');
});

test('many wrong presses make the text larger', async () => {
  const { engine, pc } = setup();
  const size = engine.textSize;
  for (let i = 0; i < 12; i++) {
    await pc.press('Settings');
    await engine.notWhatIMeant();
    engine.neverMind();
  }
  assert.ok(engine.textSize > size);
});

test('forgetting everything keeps only the looks', async () => {
  const { engine, pc } = setup();
  engine.change({ side: 'right' });
  await pc.pick('Paint', 'draw');
  engine.forgetEverything();
  assert.equal(engine.spot('app:Paint'), undefined);
  assert.deepEqual([engine.memory.words, engine.memory.next, engine.memory.side], [{}, {}, 'right']);
});

test('the memory file survives a round trip and a broken file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-'));
  const file = new MemoryFile(path.join(dir, 'a', 'memory.json'));
  assert.equal(file.load(), null);
  file.save({ ...emptyMemory(), words: { ä: 'app:x' } });
  assert.equal(file.load().words['ä'], 'app:x');
  fs.writeFileSync(file.file, '{oops');
  assert.equal(file.load(), null);
  assert.ok(fs.existsSync(`${file.file}.unreadable`));
});

test('the space for apps stays on the screen, on either side', () => {
  for (const side of ['left', 'right']) for (const slim of [true, false]) for (const [width, height] of [[1280, 720], [2560, 1440]]) {
    const v = viewer({ width, height, side, textSize: 20, slim });
    assert.ok(v.x >= 0 && v.y >= 0 && v.x + v.width <= width && v.y + v.height <= height, JSON.stringify(v));
  }
});

const TWO = [{ id: 'a', name: 'main screen' }, { id: 'b', name: 'right screen' }];
function twoScreens() {
  const s = setup();
  s.pc.opensOn = 'a';
  s.engine.setScreens(TWO);
  /** Moves a window the way a user does, some time after it opened. */
  s.pc.drag = (title, to) => {
    s.pc.look();
    s.pc.time += 5000;
    const w = s.pc.windows.find((x) => x.title.startsWith(title));
    s.pc.windows.sort((a, b) => (b === w) - (a === w));
    w.screen = to;
    s.pc.look();
  };
  return s;
}

test('an app opens on the screen where it was pressed, until it is moved', async () => {
  const { engine, pc } = twoScreens();
  engine.screen = 'b';
  await pc.press('Notepad');
  assert.equal(pc.windows[0].screen, 'b');
  assert.deepEqual(engine.memory.homes, {}); // Helm moving it is not the user moving it
  pc.look();
  pc.drag('Notepad', 'a');
  assert.deepEqual(engine.memory.homes, { 'notepad.exe': 'a' });
  await pc.press('Firefox');
  pc.windows = [];
  pc.look();
  pc.opensOn = 'b';
  await pc.press('Notepad');
  assert.equal(pc.windows[0].screen, 'a');
  engine.forgetHome('notepad.exe');
  assert.deepEqual(engine.memory.homes, {});
});

test('screens that come and go teach nothing, and apps return to theirs', async () => {
  const { engine, pc } = twoScreens();
  await pc.press('Notepad');
  pc.drag('Notepad', 'b');
  pc.time += 60000;
  const w = pc.windows[0];
  w.screen = null; // the screen is unplugged
  pc.look();
  engine.setScreens(TWO.slice(0, 1));
  w.screen = 'a';
  pc.look();
  pc.time += 60000;
  pc.look();
  assert.deepEqual(engine.memory.homes, { 'notepad.exe': 'b' });
  engine.setScreens(TWO);
  assert.equal(w.screen, 'b');
});

test('a screen that goes too fast to notice teaches nothing either', async () => {
  const { engine, pc } = twoScreens();
  await pc.press('Notepad');
  pc.drag('Notepad', 'b');
  pc.time += 60000;
  engine.screensChange();
  pc.windows[0].screen = 'a';
  pc.look();
  assert.deepEqual(engine.memory.homes, { 'notepad.exe': 'b' });
});

test('an app with windows on both screens has no one place', async () => {
  const { engine, pc } = twoScreens();
  await pc.press('Notepad');
  pc.windows.push({ ...pc.windows[0], handle: 99, title: 'Second' });
  pc.drag('Second', 'b');
  assert.deepEqual(engine.memory.homes, {});
});

test('each screen has its own app in use, and what comes after it', async () => {
  const { engine, pc } = twoScreens();
  for (let i = 0; i < 2; i++) { await pc.press('Notepad'); await pc.press('Paint'); await pc.pick('Paint'); }
  await pc.press('Firefox');
  pc.drag('Notepad', 'b');
  await pc.press('Firefox');
  assert.equal(engine.currentOn('a').name, 'Firefox');
  assert.equal(engine.currentOn('b').name, 'Notepad');
  assert.deepEqual(engine.next(4, 'b').map((e) => e.name), ['Paint']);
});

test('an app can be sent to the other screen', async () => {
  const { engine, pc } = twoScreens();
  await pc.press('Notepad');
  await engine.sendOver('a');
  assert.equal(pc.windows[0].screen, 'b');
  assert.equal(engine.memory.homes['notepad.exe'], 'b');
  assert.match(engine.message, /Notepad opens on the right screen/);
});

test('screens are named by where they are', () => {
  const at = (id, x, y) => ({ id, bounds: { x, y, width: 1920, height: 1080 } });
  const main = at(1, 0, 0);
  assert.deepEqual(screenNames([main, at(2, -1920, 100), at(3, 0, -1080), at(4, 1920, 0)], main), ['main screen', 'left screen', 'upper screen', 'right screen']);
});
