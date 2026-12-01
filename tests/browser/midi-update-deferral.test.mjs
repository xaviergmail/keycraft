import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createProgress } from '../../src/storage.ts';
import { buildRelease, serveRelease } from './site.mjs';

const SAVE_KEY = 'keycraft-midi-arcade-v1';
const stamp = 'meta[name="keycraft-release"]';
const ready = page => page.getByRole('heading', { name: 'Ready to play', exact: true });
const updateNotice = page => page.locator('.update-status');
const reloadButton = page => page.getByRole('button', { name: 'Reload to update', exact: true });

async function seed(context, retry, fixture) {
  await context.addInitScript(({ retry, fixture, key }) => {
    const marker = 'keycraft-test-seeded';
    if (sessionStorage.getItem(marker) === null) {
      if (localStorage.getItem(key) !== null) throw new Error('Test expected an empty browser profile');
      localStorage.setItem(key, JSON.stringify(fixture));
      sessionStorage.setItem(marker, '1');
    }
    const calls = [];
    globalThis.testMidi = { calls };
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      value(options) {
        const call = { sysex: options?.sysex, state: retry && !calls.length ? 'rejected' : 'pending' };
        calls.push(call);
        if (call.state === 'rejected') return Promise.reject(new Error('Simulated startup MIDI denial'));
        return new Promise(resolve => {
          globalThis.testMidi.settle = () => {
            call.state = 'resolved';
            resolve({ inputs: new Map() });
          };
        });
      },
    });
  }, { retry, fixture, key: SAVE_KEY });
}

async function expectWorker(page, slot, release) {
  const reply = await page.evaluate(async slot => {
    const worker = (await navigator.serviceWorker.ready)[slot];
    if (!worker) throw new Error(`No ${slot} worker`);
    const channel = new MessageChannel();
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Worker did not identify its release')), 2_000);
        channel.port1.onmessage = event => {
          clearTimeout(timer);
          resolve(event.data);
        };
        worker.postMessage({ type: 'KEYCRAFT_STATUS' }, [channel.port2]);
      });
    } finally {
      channel.port1.close();
    }
  }, slot);
  assert.deepEqual(reply, { type: 'KEYCRAFT_RELEASE', scope: page.url(), version: release.id });
}

function snapshot(page) {
  return page.evaluate(key => ({
    raw: localStorage.getItem(key),
    seed: sessionStorage.getItem('keycraft-test-seeded'),
    totals: [...document.querySelectorAll('.progress-totals dd')].map(node => node.textContent.trim()),
  }), SAVE_KEY);
}

async function updateScenario(t, browser, a, b, retry) {
  const site = await serveRelease(a);
  t.after(() => site.close());
  const context = await browser.newContext();
  t.after(() => context.close());
  const fixture = { ...createProgress(), xp: 1200, correct: 40, attempts: 45, achievements: ['first'] };
  await seed(context, retry, fixture);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.goto(site.url);
  await ready(page).waitFor();
  await page.getByText('Offline practice is ready.', { exact: true }).waitFor();
  // First install does not claim its page. Exercise an update of a controlled A client.
  await page.reload();
  await ready(page).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  assert.equal(await page.locator(stamp).getAttribute('content'), a.id);
  await expectWorker(page, 'active', a);
  const before = await snapshot(page);
  assert.equal(before.seed, '1');
  assert.equal(JSON.parse(before.raw).xp, fixture.xp);
  assert.deepEqual(before.totals, ['40', '1200']);

  const calls = () => page.evaluate(() => globalThis.testMidi.calls);
  const pending = { sysex: false, state: 'pending' };
  const rejected = { sysex: false, state: 'rejected' };
  const connect = page.getByRole('button', { name: 'Connect MIDI', exact: true });
  if (retry) {
    assert.deepEqual(await calls(), [rejected]);
    await connect.click();
    assert.deepEqual(await calls(), [rejected, pending]);
  } else {
    assert.deepEqual(await calls(), [pending]);
    assert.equal(await connect.count(), 0);
    assert.match(await page.locator('#midi-status').textContent(), /Connecting MIDI/);
  }
  const initialNavigations = navigations;
  site.publish(b);
  await page.evaluate(() => navigator.serviceWorker.ready.then(registration => registration.update()));

  if (retry) {
    await updateNotice(page).filter({ hasText: 'Wait for MIDI setup to finish.' }).waitFor();
    await expectWorker(page, 'waiting', b);
    assert.equal(await reloadButton(page).isDisabled(), true);
    assert.deepEqual(await calls(), [rejected, pending]);
    assert.equal(navigations, initialNavigations);
    t.diagnostic('Connect MIDI interaction also disarms automatic reload; the blocker text and disabled action prove the MIDI guard.');
    await page.evaluate(() => globalThis.testMidi.settle());
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Reload to update');
      return button && !button.disabled && !document.querySelector('.update-status').textContent.includes('Wait for MIDI setup');
    });
    assert.deepEqual(await calls(), [rejected, { sysex: false, state: 'resolved' }]);
    await ready(page).waitFor();
    await reloadButton(page).focus();
    await reloadButton(page).press('Enter');
  }

  await page.waitForFunction(({ stamp, id }) => document.querySelector(stamp)?.content === id, { stamp, id: b.id });
  await ready(page).waitFor();
  await expectWorker(page, 'active', b);
  await page.getByText('Offline practice is ready.', { exact: true }).waitFor();
  assert.ok(!(await updateNotice(page).textContent()).includes('Wait for MIDI setup'));
  if (!retry) assert.deepEqual(await calls(), [pending]);
  const after = await snapshot(page);
  assert.equal(after.seed, '1');
  assert.deepEqual(JSON.parse(after.raw), JSON.parse(before.raw));
  assert.deepEqual(after.totals, before.totals);
  assert.equal(navigations, initialNavigations + 1);
  t.diagnostic('Simulated Web MIDI at the app boundary; no native permission prompt or physical device was exercised.');
}

test('production PWA update boundaries with pending MIDI', async t => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-midi-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = await buildRelease(join(root, 'a'), 'MIDI update A');
  const b = await buildRelease(join(root, 'b'), 'MIDI update B');
  assert.notEqual(a.id, b.id);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await t.test('explicit Connect MIDI retry blocks release reload until it settles', t => updateScenario(t, browser, a, b, true));
  await t.test('untouched Ready switches automatically despite a pending startup request', t => updateScenario(t, browser, a, b, false));
});
