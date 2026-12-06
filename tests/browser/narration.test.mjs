import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { voiceCatalog } from '../../src/prompts.ts';
import { SAVE_KEY } from '../../src/progress-authority.ts';
import { fixtureOpus } from '../fixtures/opus.mjs';
import { buildRelease, serveRelease } from './site.mjs';

const ready = page => page.getByRole('heading', { name: 'Ready to play', exact: true });
const replay = page => page.getByRole('button', { name: 'Replay prompt', exact: true });
const download = page => page.getByRole('button', { name: /^Download voice catalog/ });
const endDrill = page => page.getByRole('button', { name: 'End drill', exact: true });
const loadedRelease = page => page.locator('meta[name="keycraft-release"]').getAttribute('content');
const fallbackStatus = page => page.locator('section[aria-labelledby="voice-title"] .signal').filter({
  hasText: /Recorded voice unavailable|Browser voice could not|Select Replay prompt/,
});

const successorOpus = Buffer.from(
  'T2dnUwACAAAAAAAAAAAw6xU9AAAAAFMZc8gBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAADDrFT0BAAAANGd/AQE/T3B1c1RhZ3MNAAAATGF2ZjU4Ljc2LjEwMAEAAAAeAAAAZW5jb2Rlcj1MYXZjNTguMTM0LjEwMCBsaWJvcHVzT2dnUwAEeAwAAAAAAAAw6xU9AgAAAO0LIsYEFhgZGXgL5ME27MWNjElGmXnIWCSg1F185gB4B8lyJ+FE6lXx8MDV3o2VOLQB7bnsbAB4B8l5yMlXwKISI/rvZ/Nr7bOn8e25/f2AeAfJecjJV8CiEiP672fza+2zp/Htuf3sAA==',
  'base64',
);
const opusName = bytes => `voice/${createHash('sha256').update(bytes).digest('hex')}.opus`;

async function stageVoice(dir, bytes = fixtureOpus, profile = 'a'.repeat(64)) {
  const filename = opusName(bytes).slice('voice/'.length);
  const digest = filename.slice(0, -'.opus'.length);
  const clips = [...voiceCatalog()].map(text => [text, digest, bytes.length]);
  await mkdir(dir);
  await Promise.all([
    writeFile(join(dir, filename), bytes),
    writeFile(join(dir, 'index.json'), JSON.stringify({
      schema: 1, profile, attribution: 'Synthetic Opus QA fixture',
      totalBytes: clips.length * bytes.length, clips,
    })),
  ]);
  return dir;
}

async function observeNativeAudio(context, preference = {}) {
  await context.addInitScript(({ engine, muted, unsupported }) => {
    if (!sessionStorage.getItem('voice-test-seeded')) {
      if (engine) localStorage.setItem('keycraft-voice-engine', engine);
      if (muted) localStorage.setItem('keycraft-spoken-prompts', 'off');
      sessionStorage.setItem('voice-test-seeded', 'true');
    }
    if (unsupported) {
      const supports = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (type) {
        return /ogg/i.test(type) ? '' : supports.call(this, type);
      };
    }
    globalThis.finishedRecordings = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith('blob:')) this.addEventListener('ended', () => {
        globalThis.finishedRecordings.push(this.currentTime);
      }, { once: true });
      return play.call(this);
    };
  }, preference);
}

async function startFixed(page, lessonId, key = 'C') {
  const section = lessonId === 'notes' ? 'Find your way around the keyboard' : 'Seventh chords and cadences';
  const group = page.locator('details.catalog-section').filter({ hasText: section });
  if (!await group.evaluate(details => details.open)) await group.locator(':scope > summary').click();
  const lesson = group.locator(`details[data-lesson="${lessonId}"]`);
  if (!await lesson.evaluate(details => details.open)) await lesson.locator(':scope > summary').click();
  await lesson.locator(`button[data-spelled-key="${key}"]`).click();
  const continueButton = page.getByRole('button', { name: 'Continue to drill', exact: true });
  if (await continueButton.isVisible()) await continueButton.click();
  await page.locator('#challenge-title').waitFor();
}

async function waitSavedClip(page) {
  await page.getByText(/^Saved [1-9]\d*\/\d+ clips/).waitFor();
}

async function playRecording(page) {
  const before = await page.evaluate(() => globalThis.finishedRecordings.length);
  await replay(page).click();
  await page.waitForFunction(before => globalThis.finishedRecordings.length > before, before);
  assert.ok(await page.evaluate(() => globalThis.finishedRecordings.at(-1) > 0), 'native Opus playback must advance');
}

async function loadOfflineShell(context, site) {
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  await page.goto(site.url);
  await page.getByText('Offline practice is ready.', { exact: true }).waitFor();
  await page.reload();
  await ready(page).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  return page;
}

test('packaged recordings play at both deploy paths without becoming required offline assets', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'keycraft-narration-'));
  t.after(() => rm(scratch, { force: true, recursive: true }));
  const voiceDir = await stageVoice(join(scratch, 'voice'));
  const a = await buildRelease(join(scratch, 'a'), 'Narration A', { voiceDir });
  const b = await buildRelease(join(scratch, 'b'), 'Narration B', { voiceDir });
  assert.notEqual(a.id, b.id);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const scope of ['/', '/keycraft/']) {
    await t.test(`cold and offline playback at ${scope}`, async t => {
      const media = [];
      const site = await serveRelease(a, { scope, beforeAsset: name => {
        if (name.endsWith('.opus')) media.push(name);
      } });
      t.after(() => site.close());
      const context = await browser.newContext();
      t.after(() => context.close());
      await observeNativeAudio(context);
      const page = await loadOfflineShell(context, site);
      assert.deepEqual(media, [], 'offline installation must not request media');
      await startFixed(page, 'notes');
      assert.equal(await page.locator('#challenge-title').textContent(), 'Play C');
      await waitSavedClip(page);
      assert.ok(media.length > 0, 'first playback must request the indexed recording');
      await playRecording(page);
      const count = media.length;

      await context.setOffline(true);
      await page.reload();
      await ready(page).waitFor();
      await startFixed(page, 'notes');
      await playRecording(page);
      assert.equal(media.length, count, 'offline replay must use the saved recording');
    });
  }

  await t.test('muted, browser-only, and unsupported modes never request recordings', async t => {
    for (const preference of [{ muted: true }, { engine: 'browser' }, { unsupported: true }]) {
      const requested = [];
      const site = await serveRelease(a, { beforeAsset: name => {
        if (name.includes('voice-index.') || name.endsWith('.opus')) requested.push(name);
      } });
      const context = await browser.newContext({ serviceWorkers: 'block' });
      try {
        await observeNativeAudio(context, preference);
        const page = await context.newPage();
        page.setDefaultTimeout(5_000);
        await page.goto(site.url);
        await startFixed(page, 'notes');
        await page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note="60"]').click();
        await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
        assert.deepEqual(requested, [], JSON.stringify(preference));
      } finally {
        await context.close();
        await site.close();
      }
    }
  });

  await t.test('a missing recording leaves the written prompt playable', async t => {
    const site = await serveRelease(a, { beforeAsset: name => name.endsWith('.opus') ? 404 : undefined });
    t.after(() => site.close());
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    await page.goto(site.url);
    const missing = page.waitForResponse(response => response.url().endsWith('.opus') && response.status() === 404);
    await startFixed(page, 'notes');
    await missing;
    await fallbackStatus(page).waitFor();
    await page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note="60"]').click();
    await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
    assert.equal(await page.getByText(/^Saved 0\/\d+ clips/).count(), 1);
  });

  await t.test('progression and explicit offline download defer successor reload', { timeout: 25_000 }, async t => {
    const media = [];
    const firstUnavailable = Promise.withResolvers();
    const releaseMedia = Promise.withResolvers();
    let missingMedia = false;
    const site = await serveRelease(a, { async beforeAsset(name) {
      if (!name.endsWith('.opus')) return;
      media.push(name);
      if (missingMedia) {
        firstUnavailable.resolve();
        await releaseMedia.promise;
        return 404;
      }
    } });
    t.after(() => { releaseMedia.resolve(); return site.close(); });
    const context = await browser.newContext();
    t.after(() => context.close());
    await observeNativeAudio(context);
    const page = await loadOfflineShell(context, site);
    await startFixed(page, 'notes');
    await waitSavedClip(page);
    await page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note="60"]').click();
    await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
    await endDrill(page).click();
    await page.locator('#save-status').filter({ hasText: 'Progress saved on this device.' }).waitFor();

    missingMedia = true;
    await startFixed(page, 'cadence');
    await download(page).click();
    await firstUnavailable.promise;
    site.publish(b);
    await page.evaluate(() => navigator.serviceWorker.ready.then(registration => registration.update()));
    const notice = page.locator('.update-status');
    await notice.filter({ hasText: 'Return to Ready to play' }).waitFor();
    assert.equal(await loadedRelease(page), a.id);
    const progression = page.getByRole('list', { name: 'Progression stages' });
    const currentStage = progression.locator('[aria-current="step"]');
    assert.match(await currentStage.textContent(), /Dm7/);
    const piano = page.getByRole('group', { name: 'On-screen piano', exact: true });
    for (const note of [62, 65, 69, 72]) await piano.locator(`button[data-note="${note}"]`).click();
    await currentStage.filter({ hasText: 'G7' }).waitFor();
    assert.equal(await loadedRelease(page), a.id);
    await endDrill(page).click();
    const update = page.getByRole('button', { name: 'Reload to update', exact: true });
    await notice.filter({ hasText: /voice.*download|download.*voice/i }).waitFor();
    assert.equal(await update.isDisabled(), true);
    await page.locator('#save-status').filter({ hasText: 'Progress saved on this device.' }).waitFor();
    const saved = await page.evaluate(key => localStorage.getItem(key), SAVE_KEY);
    await page.getByRole('button', { name: 'Mute spoken prompts', exact: true }).click();
    releaseMedia.resolve();
    await update.click();
    await page.waitForFunction(id => document.querySelector('meta[name="keycraft-release"]')?.content === id, b.id);
    await ready(page).waitFor();
    assert.deepEqual(JSON.parse(await page.evaluate(key => localStorage.getItem(key), SAVE_KEY)), JSON.parse(saved));

    await page.getByRole('button', { name: 'Enable spoken prompts', exact: true }).click();
    const count = media.length;
    await startFixed(page, 'notes');
    await playRecording(page);
    assert.equal(media.length, count, 'matching downloaded media must survive a release change');
  });

  await t.test('an open release falls back for retired clips and a new rendering misses the old cache', async t => {
    const successorDir = await stageVoice(join(scratch, 'successor-voice'), successorOpus, 'b'.repeat(64));
    const successor = await buildRelease(join(scratch, 'successor'), 'Incompatible narration', { voiceDir: successorDir });
    const site = await serveRelease(a);
    t.after(() => site.close());
    const context = await browser.newContext();
    t.after(() => context.close());
    await observeNativeAudio(context);
    const page = await loadOfflineShell(context, site);
    await startFixed(page, 'notes');
    await waitSavedClip(page);
    await playRecording(page);
    await endDrill(page).click();

    site.publish(successor);
    const removed = page.waitForResponse(response =>
      response.url() === site.url + opusName(fixtureOpus) && response.status() === 404);
    await startFixed(page, 'notes', 'D');
    await removed;
    await fallbackStatus(page).waitFor();
    assert.equal(await loadedRelease(page), a.id);
    await page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note="62"]').click();
    await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();

    await page.evaluate(() => navigator.serviceWorker.ready.then(registration => registration.update()));
    await page.locator('.update-status').filter({ hasText: 'Return to Ready to play' }).waitFor();
    await endDrill(page).click();
    await page.waitForFunction(id => document.querySelector('meta[name="keycraft-release"]')?.content === id, successor.id);
    await ready(page).waitFor();
    const fresh = page.waitForResponse(response =>
      response.url() === site.url + opusName(successorOpus) && response.ok());
    await startFixed(page, 'notes');
    await fresh;
    await waitSavedClip(page);
    await playRecording(page);
  });
});
