// Runs Helm on this Windows PC and presses real buttons. e2e/windows.ps1 starts it, watches the screen, and ends it.
import fs from 'node:fs';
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
await step('open File Explorer', () => press(frames()[0], 'File Explorer'));
await step('take it back', () => press(frames()[0], 'Not what I meant'));
await step('never mind', async () => (await helm.windows().find((w) => w.url().includes('viewer'))).keyboard.press('Escape'));
if (frames().length > 1) {
  await step('open the second frame', () => frames()[1].locator('#slim').click());
  await step('send over', () => press(frames()[0], /^To the/));
  await step('send back', () => press(frames()[1], /^To the/));
  await step('close the second frame', () => press(frames()[1], 'Clear the frame'));
}
say('done');
