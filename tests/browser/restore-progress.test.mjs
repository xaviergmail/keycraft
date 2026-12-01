import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { GENERATION_FIELD, PROGRESS_DB, SAVE_KEY } from '../../src/progress-authority.ts';
import { LESSONS } from '../../src/catalog.ts';
import { createProgress } from '../../src/storage.ts';
import { VOICE_CACHE_NAME } from '../../src/voice.ts';
import { buildRelease, serveRelease } from './site.mjs';

const NOW = Date.parse('2025-01-15T12:00:00Z');
const VOICE_CLIP_KEY = JSON.stringify([
  'kokoro-js@1.2.1/kokoro-82m-v1.0-onnx/q8',
  'af_heart',
  1,
  'restore acceptance clip',
]);
const readyHeading = page => page.getByRole('heading', { name: 'Ready to play', exact: true });
const saveStatus = page => page.locator('#save-status');
const restoreStatus = page => page.locator('#restore-status');
const retryButton = page => page.getByRole('button', { name: 'Retry saving', exact: true });
const restoreDialog = page => page.getByRole('dialog', { name: 'Replace saved progress?', exact: true });

function trace(overrides = {}) {
  return {
    points: 62,
    recent: [true, true, false, true, true],
    mastery: ['unaided-success', 'miss', 'unaided-success'],
    attempts: 5,
    firstTry: 4,
    halfLife: 2_700_000,
    solidified: 62,
    timings: [420, 390, 510],
    latencySlope: 1.5,
    ...overrides,
  };
}

function acceptanceProgress(xp = 1842) {
  const progress = createProgress(NOW);
  progress.xp = xp;
  progress.correct = 23;
  progress.attempts = 31;
  progress.bestStreak = 9;
  progress.achievements = ['first', 'streak', 'scales'];
  progress.modeStats = {
    notes: { attempts: 11, correct: 9 },
    scales: { attempts: 20, correct: 14 },
  };
  progress.keyStats = {
    C: { attempts: 8, correct: 7 },
    D: { attempts: 7, correct: 5 },
  };
  progress.bestScores = { 'notes:practice': 93, 'natural-minor:practice': 88 };
  progress.responseTimes = { C: [430, 510], D: [620, 580] };
  progress.freeDrills = {
    restoredLegacyDrill: { attempts: 4, correct: 3 },
    legacyImported: true,
  };
  progress.exerciseHistory = [
    {
      number: 7,
      label: 'Legacy natural minor review',
      accuracy: 75,
      curriculumScores: { notes: 91, 'natural-minor': 78 },
      testedSkills: ['notes', 'natural-minor'],
      legacyHistoryTag: 'v1-row',
    },
    {
      number: 8,
      label: 'C and D trace check',
      accuracy: 88,
      curriculumScores: { 'natural-minor': 88 },
      testedSkills: ['natural-minor'],
    },
  ];
  const cTrace = trace({
    points: 91,
    recent: [true, true, true, true, true],
    mastery: ['unaided-success', 'unaided-success', 'unaided-success', 'unaided-success'],
    attempts: 9,
    firstTry: 8,
    explainedAt: NOW - 20_000,
  });
  const dTrace = trace({
    points: 47,
    recent: [true, false, false, true],
    mastery: ['assisted', 'miss'],
    attempts: 6,
    firstTry: 3,
    explainedAt: NOW - 10_000,
  });
  progress.curriculum.courseV3.admitted = LESSONS
    .slice(0, LESSONS.findIndex(lesson => lesson.id === 'natural-minor') + 1)
    .map(lesson => lesson.id);
  progress.curriculum.courseV3.focus = { lessonId: 'natural-minor', key: 'D' };
  progress.curriculum.courseV3.offerAfter = 13;
  progress.curriculum.courseV3.guidedExplained = ['notes', 'natural-minor'];
  progress.curriculum.courseV3.concepts.notes = {
    ...trace({ points: 80, mastery: ['unaided-success', 'unaided-success'] }),
    rootTraces: { C: trace({ points: 80, mastery: ['unaided-success', 'unaided-success'] }) },
  };
  progress.curriculum.courseV3.concepts['natural-minor'] = {
    ...trace({ points: 69, mastery: ['unaided-success', 'assisted'] }),
    rootTraces: { C: cTrace, D: dTrace },
  };
  progress.curriculum.courseV3.items['natural-minor:C'] = trace({ points: 91 });
  progress.curriculum.courseV3.items['natural-minor:D'] = trace({ points: 47 });
  // Keep recognized pre-v3 records beside the canonical course.  The restore
  // parser must migrate them without manufacturing a blank progress object.
  progress.curriculum.courseV2 = {
    version: 2,
    focus: { lessonId: 'natural-minor', key: 'D' },
    concepts: {
      'natural-minor': {
        rootTraces: {
          C: { recent: [true, false], lastPracticed: NOW - 40_000 },
          D: { recent: [false, true], lastPracticed: NOW - 30_000 },
        },
      },
    },
    legacyPacingMarker: 'course-v2-preserved',
  };
  progress.legacyProgressField = { source: 'old-profile', keep: true };
  progress.voiceCache = { shouldNotTransfer: 'clip-bytes' };
  progress.heldNotes = [60, 64];
  progress.transient = { session: 'do-not-import' };
  progress.daily = { ...progress.daily, rounds: 6, notes: 30, jazz: 2 };
  return progress;
}

function stripGeneration(value) {
  const copy = structuredClone(value);
  delete copy[GENERATION_FIELD];
  return copy;
}

function validBackup(progress, exportedAt = NOW) {
  return JSON.stringify({
    exportedAt: new Date(exportedAt).toISOString(),
    application: 'Keycraft',
    progress,
  });
}

async function newContext(browser, serviceWorkers = 'block') {
  const context = await browser.newContext({ timezoneId: 'UTC', serviceWorkers });
  await context.clock.install({ time: NOW });
  return context;
}

async function seed(context, progress) {
  await context.addInitScript(({ key, value }) => {
    if (value !== undefined && localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value));
  }, { key: SAVE_KEY, value: progress });
}

async function openPage(context, site) {
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  await page.goto(site.url);
  await waitReady(page);
  return page;
}

async function waitClean(page) {
  await page.waitForFunction(() => document.querySelector('#save-status')?.textContent?.includes('Progress saved on this device.'));
  await page.waitForFunction(() => ![...document.querySelectorAll('button')]
    .some(button => button.textContent?.trim() === 'Retry saving'));
  assert.equal(await retryButton(page).count(), 0, 'clean Ready page should not retain a retry action');
}

async function waitReady(page) {
  await readyHeading(page).waitFor();
  await waitClean(page);
}

async function controlOffline(page) {
  await page.getByText('Offline practice is ready.', { exact: true }).waitFor();
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await waitReady(page);
}

async function stable(page) {
  return page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return { raw, progress: raw === null ? undefined : JSON.parse(raw) };
  }, SAVE_KEY);
}

async function expectSavedAfterReload(page, raw) {
  await page.reload();
  await waitReady(page);
  assert.equal((await stable(page)).raw, raw);
}

async function downloadText(page, name) {
  const button = page.getByRole('button', { name, exact: true });
  await button.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const path = await download.path();
  assert.ok(path, `${name} did not produce a downloadable file`);
  return readFile(path, 'utf8');
}

function parseBackup(text) {
  const envelope = JSON.parse(text);
  assert.deepEqual(Object.keys(envelope).sort(), ['application', 'exportedAt', 'progress']);
  assert.equal(envelope.application, 'Keycraft');
  return envelope;
}

async function setRestoreFile(page, contents, name = 'restore.json') {
  const value = typeof contents === 'string' ? contents : JSON.stringify(contents);
  await page.locator('#restore-file').setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(value),
  });
}

async function waitRestore(page, pattern) {
  await restoreStatus(page).waitFor();
  await page.waitForFunction(({ pattern: source }) => {
    const text = document.querySelector('#restore-status')?.textContent ?? '';
    return new RegExp(source, 'i').test(text);
  }, { pattern: pattern.source });
  return restoreStatus(page).textContent();
}

async function closeRestoreWithEscape(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
}

async function installMidi(context) {
  await context.addInitScript(() => {
    const port = {
      id: 'restore-acceptance-port',
      name: 'Restore acceptance MIDI',
      type: 'input',
      state: 'connected',
      onmidimessage: null,
    };
    const stateListeners = new Set();
    const access = {
      inputs: new Map([['restore-acceptance-port', port]]),
      addEventListener(type, listener) { if (type === 'statechange') stateListeners.add(listener); },
      removeEventListener(type, listener) { if (type === 'statechange') stateListeners.delete(listener); },
      onstatechange: null,
    };
    const state = { port, access, requests: 0, stateListeners };
    Object.defineProperty(globalThis, '__keycraftRestoreMidi', { configurable: true, value: state });
    try {
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: () => { state.requests += 1; return Promise.resolve(access); },
      });
    } catch {
      // A browser with a non-configurable Web MIDI property simply exercises
      // the virtual piano half of the isolation check.
    }
  });
}

async function installVoicePreferences(context) {
  await context.addInitScript(() => {
    localStorage.setItem('keycraft-spoken-prompts', 'off');
    localStorage.setItem('keycraft-voice-engine', 'browser');
  });
}

async function putVoiceClip(page) {
  await page.evaluate(async ({ dbName, key }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('clips')) request.result.createObjectStore('clips');
      };
      request.onerror = () => reject(request.error ?? new Error('voice cache open failed'));
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('clips', 'readwrite');
      transaction.objectStore('clips').put(new Blob(['restore-cache-bytes'], { type: 'audio/wav' }), key);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error ?? new Error('voice cache put failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('voice cache put aborted'));
    });
    database.close();
  }, { dbName: VOICE_CACHE_NAME, key: VOICE_CLIP_KEY });
}

async function voiceClipBytes(page) {
  return page.evaluate(async ({ dbName, key }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onerror = () => reject(request.error ?? new Error('voice cache open failed'));
      request.onsuccess = () => resolve(request.result);
    });
    const blob = await new Promise((resolve, reject) => {
      const transaction = database.transaction('clips', 'readonly');
      const request = transaction.objectStore('clips').get(key);
      request.onerror = () => reject(request.error ?? new Error('voice cache read failed'));
      request.onsuccess = () => resolve(request.result);
    });
    database.close();
    return blob ? [...new Uint8Array(await blob.arrayBuffer())] : null;
  }, { dbName: VOICE_CACHE_NAME, key: VOICE_CLIP_KEY });
}

async function failAuthority(page, enabled = true) {
  await page.evaluate(({ dbName, enabled: value }) => {
    globalThis.__keycraftRestoreAuthorityFailure = value;
    const proto = IDBObjectStore.prototype;
    for (const method of ['put', 'add', 'delete', 'clear']) {
      const marker = `__keycraftRestoreOriginal_${method}`;
      if (proto[marker]) continue;
      const original = proto[method];
      Object.defineProperty(proto, marker, { configurable: true, value: original });
      Object.defineProperty(proto, method, {
        configurable: true,
        value(...args) {
          if (globalThis.__keycraftRestoreAuthorityFailure && this.transaction?.db?.name === dbName) {
            throw new DOMException('Injected restore authority refusal', 'QuotaExceededError');
          }
          return original.apply(this, args);
        },
      });
    }
  }, { dbName: PROGRESS_DB, enabled });
}

async function failProjection(page, enabled = true) {
  await page.evaluate(({ key, enabled: value }) => {
    globalThis.__keycraftRestoreProjectionFailure = value;
    const proto = Storage.prototype;
    if (proto.__keycraftRestoreOriginalSetItem) return;
    const original = proto.setItem;
    Object.defineProperty(proto, '__keycraftRestoreOriginalSetItem', { configurable: true, value: original });
    Object.defineProperty(proto, 'setItem', {
      configurable: true,
      value(name, content) {
        if (globalThis.__keycraftRestoreProjectionFailure && name === key) {
          throw new DOMException('Injected restore projection failure', 'QuotaExceededError');
        }
        return original.call(this, name, content);
      },
    });
  }, { key: SAVE_KEY, enabled });
}

async function holdAuthorityTransaction(page) {
  await page.evaluate(dbName => {
    const request = indexedDB.open(dbName, 1);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(['meta', 'recovery'], 'readwrite');
      const store = transaction.objectStore('meta');
      let holding = true;
      const repeat = () => {
        if (!holding) return;
        const read = store.get('authority');
        read.onsuccess = repeat;
        read.onerror = () => {};
      };
      globalThis.__keycraftRestoreAuthorityLock = {
        started: true,
        release() {
          holding = false;
          try { transaction.abort(); } catch { /* already completed */ }
          database.close();
        },
      };
      repeat();
    };
  }, PROGRESS_DB);
  await page.waitForFunction(() => globalThis.__keycraftRestoreAuthorityLock?.started === true);
}

async function releaseAuthorityTransaction(page) {
  await page.evaluate(() => globalThis.__keycraftRestoreAuthorityLock?.release());
}

function pitchClass(title) {
  const match = /^Play ([A-G])([♯♭#b𝄪𝄫]*)$/.exec(title);
  assert.ok(match, `unexpected note prompt: ${title}`);
  const [, letter, accidental] = match;
  const offset = [...accidental].reduce((total, mark) => total + ({ '♯': 1, '#': 1, '♭': -1, b: -1, '𝄪': 2, '𝄫': -2 })[mark], 0);
  return ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter] + offset + 12) % 12;
}

async function startNotesLesson(page) {
  const section = page.locator('details.catalog-section').filter({ hasText: 'Find your way around the keyboard' });
  if (!(await section.evaluate(node => node.open))) await section.locator('summary').first().click();
  const lesson = section.locator('details[data-lesson="notes"]');
  if (!(await lesson.evaluate(node => node.open))) await lesson.locator('summary').first().click();
  await lesson.locator('button[data-spelled-key="C"]').click();
  await page.waitForFunction(() => {
    const dialog = document.querySelector('dialog[open]');
    return Boolean(document.querySelector('#challenge-title')) && (!dialog || Boolean(dialog.querySelector('button')));
  });
  const teaching = page.getByRole('button', { name: 'Continue to drill', exact: true });
  if (await teaching.count()) await teaching.click();
  await page.locator('#challenge-title').waitFor();
}

async function answerVisibleNote(page) {
  const title = (await page.locator('#challenge-title').textContent()).trim();
  const targetPitch = pitchClass(title);
  const keys = page.locator('section.monitor button[data-note]');
  const numbers = await keys.evaluateAll(nodes => nodes.map(node => Number(node.dataset.note)));
  const target = numbers.find(note => note % 12 === targetPitch);
  assert.ok(target !== undefined, `no piano target found for ${title}`);
  await keys.and(page.locator(`button[data-note="${target}"]`)).click();
  await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
}

async function claimReward(page) {
  const reward = page.getByRole('button', { name: 'Claim daily reward (+200 XP)', exact: true });
  await reward.waitFor();
  await reward.click();
  await page.getByRole('button', { name: 'Reward claimed', exact: true }).waitFor();
  await waitClean(page);
}

test('restore progress Chromium acceptance', { concurrency: 1 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-restore-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = await buildRelease(join(root, 'release'), 'restore progress acceptance');
  const successor = await buildRelease(join(root, 'successor'), 'restore progress successor');
  assert.notEqual(successor.id, release.id);
  const site = await serveRelease(release);
  t.after(() => site.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const sourceProgress = acceptanceProgress();
  const sourceContext = await newContext(browser, 'allow');
  t.after(() => sourceContext.close());
  await seed(sourceContext, sourceProgress);
  const sourcePage = await openPage(sourceContext, site);
  await controlOffline(sourcePage);
  await sourceContext.setOffline(true);
  const sourceText = await downloadText(sourcePage, 'Export progress');
  const sourceEnvelope = parseBackup(sourceText);
  assert.equal(sourceEnvelope.progress.xp, sourceProgress.xp);
  assert.equal(sourceEnvelope.progress.curriculum.courseV3.concepts['natural-minor'].rootTraces.C.points, 91);
  assert.equal(sourceEnvelope.progress.curriculum.courseV3.concepts['natural-minor'].rootTraces.D.points, 47);
  assert.deepEqual(sourceEnvelope.progress.curriculum.courseV3.admitted, sourceProgress.curriculum.courseV3.admitted);
  assert.equal(sourceEnvelope.progress.legacyProgressField.keep, true);
  assert.equal(sourceEnvelope.progress.voiceCache, undefined, 'export must omit unrelated voice data');
  assert.equal(sourceEnvelope.progress.heldNotes, undefined, 'export must omit held-note state');

  await t.test('offline source export restores into a clean profile and preserves local adapters', async t => {
    const context = await newContext(browser, 'allow');
    t.after(() => context.close());
    await installMidi(context);
    await installVoicePreferences(context);
    const page = await openPage(context, site);
    await controlOffline(page);
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await putVoiceClip(page);
    const clipBefore = await voiceClipBytes(page);
    assert.deepEqual(clipBefore, [...Buffer.from('restore-cache-bytes')]);
    await page.waitForFunction(() => document.querySelector('#midi-status')?.textContent?.includes('Restore acceptance MIDI'));
    await page.evaluate(() => globalThis.__keycraftRestoreMidi?.port.onmidimessage?.({ data: [0x90, 64, 100] }));
    await page.locator('section.monitor button[data-note="60"]').click();
    await page.locator('.note-readout').filter({ hasText: /Held:\s*C4, E4/ }).waitFor();
    const midiRequestsBefore = await page.evaluate(() => globalThis.__keycraftRestoreMidi?.requests ?? 0);
    await waitClean(page);
    await context.setOffline(true);
    const before = await stable(page);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Restore progress', exact: true }).press('Enter'),
    ]);
    await chooser.setFiles({ name: 'source-export.json', mimeType: 'application/json', buffer: Buffer.from(sourceText) });
    const dialog = restoreDialog(page);
    await dialog.waitFor();
    const preview = await dialog.textContent();
    assert.match(preview, /XP/i);
    assert.match(preview, /history|admitted|spelled|key/i);
    assert.equal((await stable(page)).raw, before.raw, 'preview must not write the saved value');
    await dialog.getByRole('button', { name: 'Replace progress', exact: true }).click();
    await waitRestore(page, /^Progress restored\./);
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    assert.deepEqual(requests, [], 'restore must not make a network request while offline');
    const midiAfter = await page.evaluate(() => ({ requests: globalThis.__keycraftRestoreMidi?.requests ?? 0 }));
    assert.equal(midiAfter.requests, midiRequestsBefore, 'restore must not restart MIDI access');
    const readout = await page.locator('.note-readout').textContent();
    assert.match(readout, /Held:\s*C4, E4/);
    assert.equal(await page.evaluate(() => localStorage.getItem('keycraft-spoken-prompts')), 'off');
    assert.equal(await page.evaluate(() => localStorage.getItem('keycraft-voice-engine')), 'browser');
    assert.deepEqual(await voiceClipBytes(page), clipBefore, 'restore must not import or clear cached clip bytes');
    const committed = (await stable(page)).progress;
    assert.deepEqual(stripGeneration(committed), sourceEnvelope.progress);
    assert.equal(await page.locator('.progress-card .progress-totals dd').nth(1).textContent(), String(sourceProgress.xp));

    await page.reload();
    await waitReady(page);
    const afterReload = parseBackup(await downloadText(page, 'Export progress'));
    assert.deepEqual(afterReload.progress, sourceEnvelope.progress, 'reload/re-export must read the durable replacement');
    assert.equal(afterReload.progress.curriculum.courseV3.concepts['natural-minor'].rootTraces.C.mastery.length, 4);
    assert.equal(afterReload.progress.curriculum.courseV3.concepts['natural-minor'].rootTraces.D.mastery.length, 2);
    t.diagnostic('Exported, restored through the keyboard chooser, and reloaded offline under the real worker. MIDI was simulated.');
  });

  await t.test('rejects malformed files, cancellation, stale previews, conflicts, and refused writes', async t2 => {
    const context = await newContext(browser);
    t2.after(() => context.close());
    await seed(context, acceptanceProgress(933));
    const page = await openPage(context, site);
    assert.equal(await page.locator('#restore-progress').isEnabled(), true, 'Ready exposes the restore action');
    await page.locator('#start-game').click();
    await page.getByRole('button', { name: 'End drill', exact: true }).waitFor();
    assert.equal(await page.locator('#restore-progress').isDisabled(), true, 'an active drill disables restore');
    assert.equal(await page.locator('#restore-file').isDisabled(), true, 'an active drill disables the file input');
    await page.getByRole('button', { name: 'End drill', exact: true }).click();
    await waitReady(page);
    const baseline = await stable(page);
    const valid = validBackup(acceptanceProgress(1777));

    await setRestoreFile(page, '{"exportedAt":', 'malformed.json');
    assert.match(await waitRestore(page, /invalid|decode|malformed/), /invalid|decode|malformed/i);
    assert.equal((await stable(page)).raw, baseline.raw, 'malformed restore must preserve the saved value');
    await expectSavedAfterReload(page, baseline.raw);
    const unsupported = JSON.parse(valid);
    unsupported.formatVersion = 1;
    await setRestoreFile(page, JSON.stringify(unsupported), 'invented-version.json');
    assert.match(await waitRestore(page, /unsupported|version/), /unsupported|version/i);
    assert.equal((await stable(page)).raw, baseline.raw, 'unsupported restore must preserve the saved value');
    await expectSavedAfterReload(page, baseline.raw);

    await setRestoreFile(page, valid);
    await restoreDialog(page).waitFor();
    await closeRestoreWithEscape(page);
    assert.equal((await stable(page)).raw, baseline.raw, 'Escape cancellation must preserve the saved value');
    await expectSavedAfterReload(page, baseline.raw);
    await setRestoreFile(page, valid);
    await restoreDialog(page).waitFor();
    await restoreDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    assert.equal((await stable(page)).raw, baseline.raw, 'explicit cancellation must preserve the saved value');
    await expectSavedAfterReload(page, baseline.raw);

    // Reselecting a file clears the old candidate rather than confirming it.
    await setRestoreFile(page, valid);
    await restoreDialog(page).waitFor();
    await setRestoreFile(page, '{"application":"wrong"}', 'reselected-invalid.json');
    assert.match(await waitRestore(page, /invalid|unsupported|application/), /invalid|unsupported|application/i);
    assert.equal(await restoreDialog(page).count(), 0, 'an invalid reselection must close the old preview');
    await setRestoreFile(page, valid);
    await restoreDialog(page).waitFor();
    await restoreDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();

    // A same-origin write unknown to the authority blocks replacement until recovery.
    const conflictContext = await newContext(browser);
    t2.after(() => conflictContext.close());
    await seed(conflictContext, acceptanceProgress(933));
    const conflictPage = await openPage(conflictContext, site);
    const conflictBefore = await stable(conflictPage);
    const divergent = { ...conflictBefore.progress, legacyDivergence: 'unresolved-before-restore' };
    await setRestoreFile(conflictPage, valid);
    await restoreDialog(conflictPage).waitFor();
    await conflictPage.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), { key: SAVE_KEY, value: divergent });
    await restoreDialog(conflictPage).getByRole('button', { name: 'Replace progress', exact: true }).click();
    assert.match(
      await waitRestore(conflictPage, /Progress was not restored\.|reconciled|conflict|older tab changed|recovery is pending/i),
      /Progress was not restored\.|reconciled|conflict|older tab changed|recovery is pending/i,
    );
    assert.equal((await stable(conflictPage)).progress.legacyDivergence, 'unresolved-before-restore');
    assert.notEqual((await stable(conflictPage)).progress.xp, 1777, 'legacy conflict must not install the candidate');
    await expectSavedAfterReload(conflictPage, conflictBefore.raw);

    // The original profile still has a clean authority head for the refusal path.
    const refusalBefore = await stable(page);
    await failAuthority(page, true);
    await setRestoreFile(page, valid);
    await restoreDialog(page).getByRole('button', { name: 'Replace progress', exact: true }).click();
    assert.match(await waitRestore(page, /^Progress was not restored\./), /^Progress was not restored\./);
    assert.equal((await stable(page)).raw, refusalBefore.raw, 'IDB refusal must preserve the old projection');
    await expectSavedAfterReload(page, refusalBefore.raw);
    await setRestoreFile(page, valid);
    await restoreDialog(page).getByRole('button', { name: 'Replace progress', exact: true }).click();
    await waitRestore(page, /^Progress restored\./);
    assert.equal((await stable(page)).progress.xp, 1777, 'a fresh selection can be approved after refusal');
    t2.diagnostic('Malformed, invented-version, Escape, explicit cancel, reselection, unresolved legacy, and injected IDB refusal all used real file/input and authority paths.');
  });

  await t.test('warns about pending work, guards the commit, and retires it only after success', async t2 => {
    const context = await newContext(browser);
    t2.after(() => context.close());
    await seed(context, acceptanceProgress(1200));
    const page = await openPage(context, site);
    const before = await stable(page);
    const valid = validBackup(acceptanceProgress(2010));
    await failAuthority(page, true);
    await startNotesLesson(page);
    await answerVisibleNote(page);
    await page.getByRole('button', { name: 'End drill', exact: true }).click();
    await retryButton(page).waitFor();
    assert.equal((await stable(page)).raw, before.raw, 'faulted exercise work must remain unsaved in the projection');
    const pendingExport = parseBackup(await downloadText(page, 'Export progress'));
    assert.ok(pendingExport.progress.daily.notes > before.progress.daily.notes, 'the current view must retain pending exercise work');

    await setRestoreFile(page, valid);
    const dialog = restoreDialog(page);
    await dialog.waitFor();
    assert.match(await dialog.textContent(), /unsaved progress/i);
    assert.match(await dialog.textContent(), /discard/i);
    const [currentDownload] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Export current progress', exact: true }).click(),
    ]);
    assert.ok(await currentDownload.path(), 'optional current export must remain available before confirmation');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    assert.equal(await retryButton(page).count(), 1, 'cancel must retain pending work');
    const afterCancel = parseBackup(await downloadText(page, 'Export progress'));
    assert.ok(afterCancel.progress.daily.notes > before.progress.daily.notes, 'cancel must retain in-memory exercise work');

    await setRestoreFile(page, valid);
    await restoreDialog(page).getByRole('button', { name: 'Replace progress', exact: true }).click();
    assert.match(await waitRestore(page, /^Progress was not restored\./), /^Progress was not restored\./);
    assert.equal(await retryButton(page).count(), 1, 'refusal must retain pending work');
    await failAuthority(page, false);
    await setRestoreFile(page, valid);
    await restoreDialog(page).getByRole('button', { name: 'Replace progress', exact: true }).click();
    await waitRestore(page, /^Progress restored\./);
    await waitClean(page);
    const approved = parseBackup(await downloadText(page, 'Export progress'));
    assert.equal(approved.progress.xp, 2010);
    assert.equal(approved.progress.daily.notes, 30, 'approved replacement must discard old pending work without replay');
    assert.equal(approved.progress.exerciseHistory[0].label, 'Legacy natural minor review');
    t2.diagnostic('A real drill attack was left queued behind an injected authority fault; cancel/refusal retained it, while approved replacement cleared it after durability.');
  });

  await t.test('reports stale previews and keeps old-generation work local in another tab', async t2 => {
    const context = await newContext(browser);
    t2.after(() => context.close());
    await seed(context, acceptanceProgress(1400));
    const [first, second] = await Promise.all([openPage(context, site), openPage(context, site)]);
    const valid = validBackup(acceptanceProgress(2440));

    await setRestoreFile(first, valid);
    await restoreDialog(first).waitFor();
    await claimReward(second);
    await waitRestore(first, /Progress changed/);
    assert.equal(await restoreDialog(first).count(), 0, 'another tab save must invalidate the old preview');
    await expectSavedAfterReload(first, (await stable(second)).raw);

    // Re-preview against the current revision, then leave old-generation work
    // queued in the second tab while the first tab replaces the head.
    await setRestoreFile(first, valid);
    await restoreDialog(first).waitFor();
    await failAuthority(second, true);
    await startNotesLesson(second);
    await answerVisibleNote(second);
    await second.getByRole('button', { name: 'End drill', exact: true }).click();
    await retryButton(second).waitFor();
    const oldGeneration = parseBackup(await downloadText(second, 'Export progress'));
    assert.ok(oldGeneration.progress.daily.notes > 30, 'second tab must retain old-generation work locally');

    await restoreDialog(first).getByRole('button', { name: 'Replace progress', exact: true }).click();
    await waitRestore(first, /^Progress restored\./);
    assert.equal((await stable(first)).progress.xp, 2440);
    const exportRecovery = 'Export save recovery';
    assert.equal(await first.getByRole('button', { name: exportRecovery, exact: true }).count(), 0);
    await failAuthority(second, false);
    await second.waitForFunction(() => (
      /replaced in another tab|reopen this tab/i.test(document.querySelector('#save-status')?.textContent ?? '')
      || [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Retry saving')
    ));
    if (await retryButton(second).count()) await retryButton(second).click();
    await second.waitForFunction(() => /replaced in another tab|reopen this tab/i.test(document.querySelector('#save-status')?.textContent ?? ''));
    assert.match(await saveStatus(second).textContent(), /replaced in another tab|reopen this tab/i);
    const retained = parseBackup(await downloadText(second, 'Export progress'));
    assert.ok(retained.progress.daily.notes > 30, 'stale batch rejection must not erase the second tab local view');
    const { recovery } = JSON.parse(await downloadText(second, exportRecovery));
    assert.ok(recovery.records.some(record => record.kind === 'stale-batch'));
    t2.diagnostic('A real same-origin revision race invalidated a preview; a second tab retained queued old-generation work until its retry encountered the authority.');
  });

  await t.test('shows the short busy guard and repairs a mirror-failed success after reload', async t2 => {
    const context = await newContext(browser, 'allow');
    t2.after(() => context.close());
    await seed(context, acceptanceProgress(1500));
    const page = await openPage(context, site);
    await controlOffline(page);
    const valid = validBackup(acceptanceProgress(2666));
    await setRestoreFile(page, valid);
    await restoreDialog(page).waitFor();
    await holdAuthorityTransaction(page);
    const dialog = restoreDialog(page);
    await dialog.getByRole('button', { name: 'Replace progress', exact: true }).click();
    const busyDialog = page.locator('dialog[open]');
    await busyDialog.getByText('Restoring progress…', { exact: true }).waitFor();
    const lifetimeXp = page.locator('.progress-card .progress-totals dd').nth(1);
    assert.equal((await lifetimeXp.textContent()).trim(), '1500');
    assert.equal(await busyDialog.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true);
    assert.equal(await busyDialog.getByRole('button', { name: 'Replace progress', exact: true }).isDisabled(), true);
    assert.equal(await page.locator('#restore-file').isDisabled(), true);
    assert.equal(await page.locator('#start-game').isDisabled(), true);
    assert.equal(await page.locator('#just-practice').isDisabled(), true);
    site.publish(successor);
    await page.evaluate(() => navigator.serviceWorker.ready.then(registration => registration.update()));
    const notice = page.locator('.update-status');
    await notice.filter({ hasText: 'Wait for progress restore to finish.' }).waitFor();
    const update = page.locator('nav.room-links button').filter({ hasText: 'Reload to update' });
    assert.equal(await update.isDisabled(), true);
    const stamp = page.locator('meta[name="keycraft-release"]');
    assert.equal(await stamp.getAttribute('content'), release.id);
    await releaseAuthorityTransaction(page);
    await waitRestore(page, /^Progress restored\./);
    assert.equal((await lifetimeXp.textContent()).trim(), '2666');
    assert.equal(await update.isEnabled(), true);
    await update.press('Enter');
    await page.waitForFunction(id => document.querySelector('meta[name="keycraft-release"]')?.content === id, successor.id);
    await waitReady(page);
    assert.equal((await stable(page)).progress.xp, 2666);

    const repairedContext = await newContext(browser);
    t2.after(() => repairedContext.close());
    await seed(repairedContext, acceptanceProgress(1500));
    const repaired = await openPage(repairedContext, site);
    const repairedValid = validBackup(acceptanceProgress(2777));
    await setRestoreFile(repaired, repairedValid);
    await restoreDialog(repaired).waitFor();
    await failProjection(repaired, true);
    await restoreDialog(repaired).getByRole('button', { name: 'Replace progress', exact: true }).click();
    const warning = await waitRestore(repaired, /^Progress restored\./);
    assert.match(warning, /Retry saving/i, 'mirror failure is a successful replacement with a repair warning');
    await failProjection(repaired, false);
    await repaired.reload();
    await waitReady(repaired);
    assert.equal((await stable(repaired)).progress.xp, 2777, 'reload must repair and retain the authoritative replacement');
    assert.equal(await retryButton(repaired).count(), 0);
    t2.diagnostic('Held the actual write transaction, observed play and a verified update blocked until commit, and repaired a failed projection on reload.');
  });
});
