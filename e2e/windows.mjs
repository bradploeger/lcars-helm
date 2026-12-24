// Runs Helm on this Windows PC and presses real buttons. e2e/windows.ps1 starts it, watches the screen, and ends it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const helm = await _electron.launch({ args: ['.'] });
fs.writeFileSync('shots/pid.txt', String(await helm.evaluate(() => process.pid)));
helm.context().setDefaultTimeout(5000);
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
const say = (text) => fs.appendFileSync('shots/presses.txt', `${new Date().toISOString()} ${text}\n`);
const frames = () => helm.windows().filter((w) => w.url().includes('frame'));
async function step(what, action) {
  try { await action(); say(`${what}: ${await frames()[0].locator('#message').textContent()}`); } catch (e) { say(`FAILED ${what}: ${e.message.split('\n')[0]}`); }
  await wait(3);
}
const press = (w, name) => w.getByRole('button', { name }).first().click();
await wait(7);
say(`${frames().length} frames`);
const page = () => helm.windows().find((w) => w.url().includes('viewer'));
await step('open File Explorer', async () => {
  await press(frames()[0], 'Find');
  await page().getByRole('button', { name: 'File Explorer', exact: true }).click();
});
await step('take it back', () => press(frames()[0], 'Not what I meant'));
await step('never mind', async () => (await helm.windows().find((w) => w.url().includes('viewer'))).keyboard.press('Escape'));
if (frames().length > 1) {
  await step('open the second frame', () => frames()[1].locator('#slim').click());
  await step('send over', () => press(frames()[0], /^To the/));
  await step('send back', () => press(frames()[1], /^To the/));
  await step('close the second frame', () => press(frames()[1], 'Clear the frame'));
}
// Files, on real files, with the real Recycle Bin.
const folder = path.join(os.homedir(), 'Documents', 'Helm test');
fs.mkdirSync(path.join(folder, 'Inside'), { recursive: true });
for (const f of ['one.txt', 'two.txt']) fs.writeFileSync(path.join(folder, f), f);
const there = (...f) => fs.existsSync(path.join(folder, ...f));
const make = async (test, what) => { for (let i = 0; i < 80; i++) { if (await test()) return; await wait(0.05); } throw new Error(what); };
const row = (name) => page().locator('#list').getByRole('button', { name, exact: true }).click();
const place = (name) => page().locator('#places').getByRole('button', { name }).click();
const takeBack = () => press(frames()[0], 'Not what I meant');
await step('open Files', async () => {
  await press(frames()[0], /^Files$/);
  await place(/^Documents/);
  await row('Helm test');
  await page().locator('#list').getByRole('button', { name: 'two.txt', exact: true }).waitFor();
});
await step('delete', async () => { await row('Mark one.txt'); await press(page(), 'Delete'); await make(() => !there('one.txt'), 'still there'); });
await step('bring it back', async () => { await takeBack(); await make(() => there('one.txt'), 'not back'); });
await step('move', async () => { await row('Mark two.txt'); await press(page(), 'Move'); await row('Inside'); await press(page(), 'Put here'); await make(() => there('Inside', 'two.txt') && !there('two.txt'), 'not moved'); });
await step('move it back', async () => { await takeBack(); await make(() => there('two.txt'), 'not moved back'); });
await step('look at the drive', async () => {
  await place(/^Drive C/);
  await page().locator('#list').getByRole('button', { name: 'Windows', exact: true }).waitFor();
  if (await page().locator('#list').getByText('pagefile.sys').count()) throw new Error('hidden files show');
});
await step('open a file', async () => {
  await place(/^Documents/);
  await row('Helm test');
  await row('one.txt');
  await make(async () => /opening one/i.test(await frames()[0].locator('#message').textContent()), 'does not open');
});
await step('open Files again', () => press(frames()[0], /^Files$/));
await wait(4);
say('done');
