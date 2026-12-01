import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { GENERATION_FIELD, SAVE_KEY } from '../../src/progress-authority.ts';
import { createProgress } from '../../src/storage.ts';
import { buildRelease, serveRelease } from './site.mjs';

const NOW = Date.parse('2025-01-15T12:00:00Z');
const readyHeading = page => page.getByRole('heading', { name: 'Ready to play', exact: true });
const savedStatus = page => page.locator('#save-status');
const retryButton = page => page.getByRole('button', { name: 'Retry saving', exact: true });
const recoveryButton = page => page.getByRole('button', { name: 'Export save recovery', exact: true });

function fixture() {
  const progress = createProgress(NOW);
  progress.xp = 600;
  progress.correct = 4;
  progress.attempts = 6;
  progress.achievements = ['first'];
  progress.freeDrills = { seededBy: 'cross-tab-browser-regression' };
  progress.exerciseHistory = Array.from({ length: 10 }, (_, index) => ({
    number: index + 1,
    label: `Seeded exercise ${index + 1}`,
    accuracy: 75,
    curriculumScores: { notes: 50 },
    testedSkills: ['notes'],
  }));
  progress.daily = { ...progress.daily, rounds: 5, notes: 20, jazz: 2 };
  return progress;
}

async function seed(context, progress) {
  await context.addInitScript(({ key, value }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
  }, { key: SAVE_KEY, value: progress });
}

async function waitClean(page) {
  await savedStatus(page).waitFor();
  await page.waitForFunction(() => (
    document.querySelector('#save-status')?.textContent?.includes('Progress saved on this device.')
  ));
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Retry saving'));
  assert.equal(await retryButton(page).count(), 0, 'a clean page must not retain a retry action');
}

async function waitReady(page, { clean = true } = {}) {
  await readyHeading(page).waitFor();
  await savedStatus(page).waitFor();
  if (clean) await waitClean(page);
}

async function stable(page) {
  return page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return { raw, progress: raw === null ? undefined : JSON.parse(raw) };
  }, SAVE_KEY);
}

async function waitStableRaw(page, raw) {
  await page.waitForFunction(({ key, expected }) => localStorage.getItem(key) === expected, { key: SAVE_KEY, expected: raw });
}

async function waitProgress(page, { correctAtLeast }) {
  await page.waitForFunction(({ key, minimum }) => {
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    try {
      return JSON.parse(raw).correct >= minimum;
    } catch {
      return false;
    }
  }, { key: SAVE_KEY, minimum: correctAtLeast });
}

async function newContext(browser) {
  const context = await browser.newContext({ timezoneId: 'UTC', serviceWorkers: 'block' });
  await context.clock.install({ time: NOW });
  return context;
}

async function openPage(context, site) {
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.goto(site.url);
  await waitReady(page);
  return page;
}

async function openPair(context, site) {
  const [a, b] = await Promise.all([openPage(context, site), openPage(context, site)]);
  assert.equal(new URL(a.url()).origin, new URL(b.url()).origin);
  return { a, b };
}

async function openDetails(locator) {
  if (!(await locator.evaluate(node => node.open))) await locator.locator('summary').first().click();
}

async function startNotesLesson(page) {
  const section = page.locator('details.catalog-section').filter({ hasText: 'Find your way around the keyboard' });
  await openDetails(section);
  const lesson = section.locator('details[data-lesson="notes"]');
  await openDetails(lesson);
  await lesson.locator('button[data-spelled-key="C"]').click();
  await page.waitForFunction(() => {
    const dialog = document.querySelector('dialog[open]');
    return Boolean(document.querySelector('#challenge-title')) && (!dialog || Boolean(dialog.querySelector('button')));
  });
  const teaching = page.getByRole('button', { name: 'Continue to drill', exact: true });
  if (await teaching.count()) await teaching.click();
  await page.locator('#challenge-title').waitFor();
}

function pitchClass(title) {
  const match = /^Play ([A-G])([♯♭#b𝄪𝄫]*)$/.exec(title);
  assert.ok(match, `unexpected note prompt: ${title}`);
  const [, letter, accidental] = match;
  const offset = [...accidental].reduce((total, mark) =>
    total + ({ '♯': 1, '#': 1, '♭': -1, b: -1, '𝄪': 2, '𝄫': -2 })[mark], 0);
  return ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter] + offset + 12) % 12;
}

async function playVisibleNote(page, mistake) {
  const title = (await page.locator('#challenge-title').textContent()).trim();
  const targetPitch = pitchClass(title);
  const keys = page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note]');
  const numbers = await keys.evaluateAll(nodes => nodes.map(node => Number(node.dataset.note)));
  const targetValue = numbers.find(note => note % 12 === targetPitch);
  assert.ok(targetValue, `visible prompt ${title} did not identify a piano key`);

  if (mistake) {
    const wrongValue = numbers.find(note => note % 12 !== targetPitch);
    assert.ok(wrongValue, `no wrong piano key available for ${title}`);
    await keys.and(page.locator(`button[data-note="${wrongValue}"]`)).click();
  }
  await keys.and(page.locator(`button[data-note="${targetValue}"]`)).click();
}

async function currentRound(page) {
  const text = (await page.locator('#round-label').textContent()).trim();
  const match = text.match(/Round\s+(\d+)\/(\d+)/);
  assert.ok(match, `unexpected round label ${text}`);
  return { number: Number(match[1]), total: Number(match[2]) };
}

async function completeExercises(first, second) {
  const start = await currentRound(first);
  assert.deepEqual(await currentRound(second), start);
  for (let number = 1; number <= start.total; number += 1) {
    await playVisibleNote(first, false);
    await playVisibleNote(second, true);
    await first.clock.fastForward(900);
    if (number < start.total) {
      await Promise.all([first, second].map(page => page.locator('#round-label')
        .filter({ hasText: `Round ${number + 1}/${start.total}` }).waitFor()));
    }
  }
  await Promise.all([first, second].map(async page => {
    await page.getByRole('heading', { name: 'Exercise complete', exact: true }).waitFor();
    await waitClean(page);
  }));
}

async function completeOneRound(page, { mistake = false } = {}) {
  await startNotesLesson(page);
  const round = await currentRound(page);
  assert.equal(round.number, 1);
  await playVisibleNote(page, mistake);
  await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
}

async function claimBoth(first, second) {
  const reward = page => page.getByRole('button', { name: 'Claim daily reward (+200 XP)', exact: true });
  await Promise.all([first, second].map(async page => {
    const button = reward(page);
    assert.equal(await button.isEnabled(), true, 'both pages should see the eligible reward');
    await button.focus();
  }));
  // If one page rebases first, Enter on that page must have no effect; if both
  // submit, the authority grants the reward only once.
  await Promise.all([first.keyboard.press('Enter'), second.keyboard.press('Enter')]);
  await Promise.all([first, second].map(async page => {
    await page.getByRole('button', { name: 'Reward claimed', exact: true }).waitFor();
    await waitClean(page);
  }));
}

async function downloadText(page, name) {
  const button = page.getByRole('button', { name, exact: true });
  await button.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const path = await download.path();
  assert.ok(path, `download ${name} did not produce a file`);
  return readFile(path, 'utf8');
}
function ordinaryEnvelope(text) {
  const envelope = JSON.parse(text);
  assert.deepEqual(Object.keys(envelope).sort(), ['application', 'exportedAt', 'progress']);
  assert.equal(envelope.application, 'Keycraft');
  return envelope;
}

function containsString(value, expected) {
  if (typeof value === 'string') return value === expected || value.includes(expected);
  if (Array.isArray(value)) return value.some(item => containsString(item, expected));
  if (value && typeof value === 'object') return Object.values(value).some(item => containsString(item, expected));
  return false;
}

async function legacyWriter(context, site, raw) {
  const writer = await context.newPage();
  const url = new URL('legacy-writer.html', site.url).href;
  await writer.route(url, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><title>Uncoordinated save writer</title>',
  }));
  await writer.goto(url);
  await writer.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: SAVE_KEY, value: raw });
  await writer.close();
}

async function failProjection(page) {
  await page.evaluate(key => {
    globalThis.__keycraftProjectionFailure = true;
    const proto = Storage.prototype;
    if (proto.__keycraftOriginalSetItem) return;
    const original = proto.setItem;
    Object.defineProperty(proto, '__keycraftOriginalSetItem', { value: original, configurable: true });
    Object.defineProperty(proto, 'setItem', {
      configurable: true,
      value(keyName, value) {
        if (globalThis.__keycraftProjectionFailure && keyName === key) {
          throw new DOMException('Injected projection failure', 'QuotaExceededError');
        }
        return original.call(this, keyName, value);
      },
    });
  }, SAVE_KEY);
}

async function failAuthority(page) {
  await page.evaluate(() => {
    globalThis.__keycraftAuthorityFailure = true;
    const proto = IDBObjectStore.prototype;
    for (const method of ['put', 'add', 'delete', 'clear']) {
      const marker = `__keycraftOriginal_${method}`;
      if (proto[marker]) continue;
      const original = proto[method];
      Object.defineProperty(proto, marker, { value: original, configurable: true });
      Object.defineProperty(proto, method, {
        configurable: true,
        value(...args) {
          if (globalThis.__keycraftAuthorityFailure) {
            throw new DOMException('Injected authority transaction failure', 'QuotaExceededError');
          }
          return original.apply(this, args);
        },
      });
    }
  });
}

async function blockAuthorityOnFirstOpen(context) {
  await context.addInitScript(() => {
    if (sessionStorage.getItem('cross-tab-authority-blocked') === '1') return;
    sessionStorage.setItem('cross-tab-authority-blocked', '1');
    Object.defineProperty(indexedDB, 'open', {
      configurable: true,
      value() {
        throw new DOMException('Injected unavailable authority', 'InvalidStateError');
      },
    });
  });
}

async function runOrder(browser, site, order, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  await seed(context, fixture());
  const { a, b } = await openPair(context, site);
  const baseline = (await stable(a)).progress;
  const first = order === 'A-then-B' ? a : b;
  const second = order === 'A-then-B' ? b : a;
  // Both rounds are already underway when the first page commits a clear.
  await Promise.all([startNotesLesson(first), startNotesLesson(second)]);

  await completeExercises(first, second);
  const beforeClaims = await stable(a);
  await claimBoth(first, second);
  await Promise.all([a.reload(), b.reload()]);
  await Promise.all([waitReady(a), waitReady(b)]);
  const afterClaims = await stable(a);
  assert.equal(afterClaims.progress.xp - beforeClaims.progress.xp, 200, `${order}: concurrent daily claims must grant exactly one 200 XP reward`);
  assert.deepEqual((await stable(b)).progress, afterClaims.progress, `${order}: both pages reload the same head`);
  const progress = afterClaims.progress;
  assert.equal(progress.correct - baseline.correct, 20, `${order}: both exercises must be reduced once`);
  assert.equal(progress.attempts - baseline.attempts, 20, `${order}: each completed round must count once`);
  assert.equal(progress.daily.rounds - baseline.daily.rounds, 20, `${order}: daily rounds must count once`);
  assert.equal(progress.daily.notes - baseline.daily.notes, 30, `${order}: note attacks must count once`);
  assert.equal(progress.daily.jazz, 2, `${order}: seeded harmony eligibility must remain intact`);
  assert.equal(progress.daily.claimed, true, `${order}: daily reward claim must be durable`);
  assert.equal(progress.exerciseHistory.length, 10, `${order}: completed summaries must retain only the latest ten rows`);
  assert.ok(progress.exerciseHistory.slice(-2).every(row => !row.label.startsWith('Seeded exercise')), `${order}: both new summaries must remain in bounded history`);
  assert.deepEqual(progress.exerciseHistory.slice(-2).map(row => row.number), [11, 12]);

  const baselineLesson = baseline.curriculum.courseV3.concepts.notes?.mastery?.length ?? 0;
  const currentLesson = progress.curriculum.courseV3.concepts.notes?.mastery?.length ?? 0;
  const baselineKey = baseline.curriculum.courseV3.concepts.notes?.rootTraces?.C?.mastery?.length ?? 0;
  const currentKey = progress.curriculum.courseV3.concepts.notes?.rootTraces?.C?.mastery?.length ?? 0;
  assert.equal(currentLesson - baselineLesson, 20, `${order}: classified lesson mastery must not duplicate`);
  assert.equal(currentKey - baselineKey, 20, `${order}: spelled-key mastery must not duplicate`);
  assert.equal(await retryButton(a).count(), 0, `${order}: reload must not leave a permanent save blocker`);
  assert.equal(await retryButton(b).count(), 0, `${order}: second page must not leave a permanent save blocker`);
  t.diagnostic(`${order} used two live same-origin pages, production fixed-note rounds, and data-note piano attacks; no physical MIDI device was used.`);
}

async function runLegacyCase(browser, site, kind, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  const base = fixture();
  if (kind === 'copied-marker') base[GENERATION_FIELD] = 7;
  await seed(context, base);
  const page = await openPage(context, site);
  const before = await stable(page);
  assert.ok(before.raw);
  const beforeProgress = before.progress;
  let candidate;
  if (kind === 'valid') {
    candidate = { ...beforeProgress, xp: beforeProgress.xp + 999, freeDrills: { legacyWriter: true } };
  } else if (kind === 'copied-marker') {
    assert.equal(beforeProgress[GENERATION_FIELD], 7);
    candidate = {
      ...beforeProgress,
      xp: beforeProgress.xp + 777,
      unknownLegacyField: 'changed-with-copied-marker',
    };
  }
  const candidateRaw = kind === 'malformed' ? '{"xp":' : JSON.stringify(candidate);
  await legacyWriter(context, site, candidateRaw);
  await page.reload();
  await waitReady(page);
  await waitStableRaw(page, before.raw);

  const recoveryText = await downloadText(page, 'Export save recovery');
  const recovery = JSON.parse(recoveryText);
  assert.ok(containsString(recovery, candidateRaw), `${kind}: raw legacy bytes must remain downloadable`);
  const ordinary = ordinaryEnvelope(await downloadText(page, 'Export progress'));
  const { [GENERATION_FIELD]: _generation, ...expectedProgress } = (await stable(page)).progress;
  assert.deepEqual(ordinary.progress, expectedProgress, `${kind}: ordinary export excludes authority metadata`);
  assert.equal(await retryButton(page).count(), 0, `${kind}: repaired observed divergence must be nonblocking`);
  t.diagnostic(`${kind}: a same-origin blank page reproduced a previous release's direct stable-key writer; it did not run the full older release.`);
}

async function runUnseenBootstrapCase(browser, site, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  const candidate = fixture();
  candidate.xp += 333;
  candidate.unknownBeforeBootstrap = 'not reconstructable';
  await seed(context, candidate);
  const page = await openPage(context, site);
  const after = await stable(page);
  assert.equal(after.progress.xp, candidate.xp, 'the first bootstrap must use the exact pre-coordination stable candidate');
  assert.equal(await recoveryButton(page).count(), 0, 'a write before first bootstrap is not an observed divergence');
  t.diagnostic('The first-bootstrap case intentionally makes no claim to recover a write made before any cooperating page existed.');
}

async function runProjectionFailure(browser, site, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  await seed(context, fixture());
  const page = await openPage(context, site);
  const before = await stable(page);
  await failProjection(page);
  await completeOneRound(page);
  await retryButton(page).waitFor();
  assert.equal((await stable(page)).raw, before.raw, 'projection failure must preserve the prior stable bytes');
  ordinaryEnvelope(await downloadText(page, 'Export progress'));
  assert.equal(await retryButton(page).count(), 1, 'ordinary export must not clear a projection failure blocker');
  await page.evaluate(() => { globalThis.__keycraftProjectionFailure = false; });
  await retryButton(page).click();
  await waitClean(page);
  await waitProgress(page, { correctAtLeast: before.progress.correct + 1 });
  assert.equal(await retryButton(page).count(), 0, 'the same tab must clear Retry saving only after projection recovery');
  t.diagnostic('Projection failure was injected in the real localStorage setItem path; the authority head was not rolled back.');
}

async function runAuthorityFailure(browser, site, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  await seed(context, fixture());
  const page = await openPage(context, site);
  const before = await stable(page);
  await failAuthority(page);
  await completeOneRound(page);
  await retryButton(page).waitFor();
  assert.equal((await stable(page)).raw, before.raw, 'failed authority transaction must preserve the old projection');
  await page.evaluate(() => { globalThis.__keycraftAuthorityFailure = false; });
  await retryButton(page).click();
  await waitClean(page);
  await waitProgress(page, { correctAtLeast: before.progress.correct + 1 });
  assert.equal(await retryButton(page).count(), 0, 'a recovered authority transaction must not leave a permanent latch');
  t.diagnostic('IDBObjectStore write methods were temporarily failed in Chromium; no stale whole-object localStorage fallback was accepted.');
}

async function runUnavailableStorage(browser, site, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  await seed(context, fixture());
  await blockAuthorityOnFirstOpen(context);
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.goto(site.url);
  await waitReady(page, { clean: false });
  const before = await stable(page);
  await completeOneRound(page);
  const status = await savedStatus(page).textContent();
  assert.ok(!status.includes('Progress saved on this device.'), 'unavailable authority work must not report durable success');
  assert.equal((await stable(page)).raw, before.raw, 'unavailable authority must not fall back to a stale localStorage snapshot');
  ordinaryEnvelope(await downloadText(page, 'Export progress'));
  assert.equal((await stable(page)).raw, before.raw, 'ordinary export must not change an unavailable authority');
  await page.reload();
  await waitReady(page);
  assert.equal((await stable(page)).raw, before.raw, 'a reopen without a successful receipt must preserve the prior head');
  t.diagnostic('IndexedDB open was blocked for the first page only; the round remained playable/exportable but was intentionally not claimed durable.');
}

async function runReopenRepair(browser, site, t) {
  const context = await newContext(browser);
  t.after(() => context.close());
  await seed(context, fixture());
  const page = await openPage(context, site);
  const before = await stable(page);
  await failProjection(page);
  await completeOneRound(page);
  await retryButton(page).waitFor();
  await page.close();

  const reopened = await openPage(context, site);
  await waitProgress(reopened, { correctAtLeast: before.progress.correct + 1 });
  assert.notEqual((await stable(reopened)).raw, before.raw, 'a cooperating reopen must repair an authority commit left before projection');
  assert.equal(await retryButton(reopened).count(), 0, 'reopen repair must clear the projection warning after actual repair');
  t.diagnostic('A page close simulated interruption after an authority commit and before projection; this test does not claim a real browser crash.');
}

test('cross-tab progress authority browser regressions', { concurrency: 3 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-cross-tab-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = await buildRelease(join(root, 'release'), 'cross-tab progress authority');
  const site = await serveRelease(release);
  t.after(() => site.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  await Promise.all([
    t.test('A then B retains both exercises and one daily claim', t => runOrder(browser, site, 'A-then-B', t)),
    t.test('B then A retains both exercises and one daily claim', t => runOrder(browser, site, 'B-then-A', t)),
    t.test('valid legacy candidate is captured before repair', t => runLegacyCase(browser, site, 'valid', t)),
    t.test('malformed legacy candidate is captured before repair', t => runLegacyCase(browser, site, 'malformed', t)),
    t.test('copied marker and unknown bytes are still a divergence', t => runLegacyCase(browser, site, 'copied-marker', t)),
    t.test('writes before first bootstrap are outside the observed recovery boundary', t => runUnseenBootstrapCase(browser, site, t)),
    t.test('projection failure retries in the same tab', t => runProjectionFailure(browser, site, t)),
    t.test('authority transaction failure retries without localStorage fallback', t => runAuthorityFailure(browser, site, t)),
    t.test('unavailable authority leaves playable unsaved work', t => runUnavailableStorage(browser, site, t)),
    t.test('reopen repairs an interrupted projection', t => runReopenRepair(browser, site, t)),
  ]);
});
