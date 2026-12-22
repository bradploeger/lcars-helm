// Starts Helm on a pretend PC, uses it, and saves pictures to shots/. Run: xvfb-run -s "-screen 0 2646x768x24" node e2e/run.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-'));
const helm = await _electron.launch({ args: ['.', '--no-sandbox'], env: { ...process.env, HELM_FOLDER: folder } });
helm.process().stderr.on('data', (d) => /error/i.test(d) && !/dbus|gpu|vaapi|gl_/i.test(d) && console.log(String(d)));
helm.context().setDefaultTimeout(5000);
await helm.firstWindow();
const named = (n) => helm.windows().filter((w) => w.url().includes(n));
while (!named('frame').length || !named('viewer').length) await new Promise((r) => setTimeout(r, 50));
const [frame, page] = ['frame', 'viewer'].map((n) => named(n)[0]);
/** Pretends that these screens are connected. */
const screens = (...all) => helm.evaluate(({ screen }, list) => {
  const displays = list.map(([n, x, width]) => ({ id: n === 1 ? screen.getPrimaryDisplay().id : n, bounds: { x, y: 0, width, height: 768 }, workArea: { x, y: 0, width, height: 768 }, scaleFactor: 1 }));
  screen.getAllDisplays = () => displays;
  screen.getPrimaryDisplay = () => displays[0];
  screen.emit('display-added', {}, displays.at(-1));
}, all);
const until = async (test, what) => { for (let i = 0; i < 100; i++) { if (await test()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(what); };
for (const w of [frame, page]) w.on('console', (m) => m.type() === 'error' && console.log(w.url(), m.text()));
const shot = async (name) => { await frame.waitForTimeout(700); await frame.screenshot({ path: `shots/${name}.png` }); };
const press = (text, w = frame) => w.getByRole('button', { name: text, exact: true }).first().click();
const said = (re) => frame.waitForFunction((r) => new RegExp(r, 'i').test(document.getElementById('message').textContent), re);
const box = (text) => frame.locator('#rail').getByRole('button', { name: text, exact: true }).boundingBox();

await frame.getByRole('button', { name: 'Notepad' }).waitFor();
await screens([1, 0, 1366]);
await shot('1-first-day');
const before = await box('Notepad');
for (const a of ['Notepad', 'Firefox', 'Notepad', 'Firefox', 'Notepad', 'Terminal', 'Notepad', 'Firefox', 'Notepad']) { await press(a); await frame.waitForTimeout(80); }
await frame.waitForTimeout(700);
const after = await box('Notepad');
assert.ok(after.height > before.height * 1.3, `grew from ${before.height} to ${after.height}`);
assert.ok((await frame.locator('#next').innerText()).match(/firefox/i));

await press('Find');
await page.keyboard.type('and');
assert.ok(await page.getByRole('button', { name: 'z', exact: true }).isDisabled());
await page.waitForTimeout(200);
await page.screenshot({ path: 'shots/2-find.png' });
await page.keyboard.press('Enter');
await said('opening android studio');
await shot('3-used');

await press('Not what I meant');
await page.getByText('What did you want?').waitFor();
await page.screenshot({ path: 'shots/4-asking.png' });
await press('Inkscape', page);
await said('inkscape');

for (const [tab, n] of [['What Helm knows', 5], ['Setup', 6], ['About', 7]]) {
  await press('Helm');
  await press(tab, page);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `shots/${n}-${tab.split(' ').at(-1).toLowerCase()}.png` });
}
await press('Setup', page);
await press('Right', page);
await press('Constitution-III Class', page);
await press('Larger', page);
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/8-setup-large.png' });
await page.keyboard.press('Escape');
await shot('9-right');
await press('Clear the frame');
await shot('10-slim');
await press('Bring the frame back');

// A second screen starts as an edge, opens into a frame of its own, and can go and come back.
await press('Helm');
for (const b of ['Setup', 'Left', 'Normal', 'Galaxy Class']) await press(b, page);
await page.keyboard.press('Escape');
await screens([1, 0, 1366], [2, 1366, 1280]);
await until(() => named('frame').length === 2, 'no second frame');
const second = named('frame').find((w) => w !== frame);
await second.getByRole('button', { name: 'Bring the frame back' }).waitFor();
await second.screenshot({ path: 'shots/11-second-edge.png' });
await press('Bring the frame back', second);
await press('Notepad');
await press('To the right screen');
await said('notepad opens on the right screen');
await second.locator('#rail .current', { hasText: 'Notepad' }).waitFor();
await second.waitForTimeout(700);
await second.screenshot({ path: 'shots/12-second-frame.png' });
await shot('13-main-with-second');
await press('Find', second);
await page.waitForTimeout(200);
assert.ok((await helm.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('viewer')).getBounds().x)) > 1366, 'Find opens where it was pressed');
await page.keyboard.press('Escape');
await screens([1, 0, 1366]);
await until(() => named('frame').length === 1, 'the frame of a screen that is gone stays');
await frame.locator('#rail .current', { hasText: 'Notepad' }).waitFor();
assert.ok(await frame.locator('#send').isHidden());
await screens([1, 0, 1366], [2, 1366, 1280]);
await until(() => named('frame').length === 2, 'no second frame again');
const again = named('frame').find((w) => w !== frame);
await again.locator('#rail .current', { hasText: 'Notepad' }).waitFor();
await press('Helm');
await page.getByText('Notepad opens on the right screen').waitFor();
await page.waitForTimeout(200);
await page.screenshot({ path: 'shots/14-knows-screens.png' });
await page.keyboard.press('Escape');

// Nothing gets out.
const out = await page.evaluate(() => fetch('https://example.com').then(() => 'reached', () => 'blocked'));
assert.equal(out, 'blocked');
const memory = JSON.parse(fs.readFileSync(path.join(folder, 'memory.json'), 'utf8'));
assert.ok(memory.next['app:Notepad']['app:Firefox'] >= 2);
await press('Helm');
await press('Setup', page);
await Promise.all([helm.waitForEvent('close'), press('Leave Helm', page)]);
console.log('ok');
