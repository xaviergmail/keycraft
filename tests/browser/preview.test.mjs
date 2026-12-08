import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import test from 'node:test';
import { build } from 'vite';
import { chromium } from 'playwright';
import { fixtureOpus } from '../fixtures/opus.mjs';
import { buildRelease } from './site.mjs';
import { opusName, stageVoice } from './voice-fixture.mjs';

const run = promisify(execFile);
const previewPr = '42';
const previewHead = 'a'.repeat(40);
const previewMerge = 'b'.repeat(40);
const productionScope = '/keycraft/';
const previewScope = `/keycraft-previews/pr/${previewPr}/`;
const types = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'text/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=UTF-8',
  '.opus': 'audio/ogg',
};

async function buildPreview(outDir, voiceDir) {
  const names = ['KEYCRAFT_PREVIEW_PR', 'KEYCRAFT_PREVIEW_HEAD', 'KEYCRAFT_PREVIEW_MERGE', 'KEYCRAFT_VOICE_DIR'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.KEYCRAFT_PREVIEW_PR = previewPr;
  process.env.KEYCRAFT_PREVIEW_HEAD = previewHead;
  process.env.KEYCRAFT_PREVIEW_MERGE = previewMerge;
  process.env.KEYCRAFT_VOICE_DIR = voiceDir;
  try {
    await build({ mode: 'pr-preview', logLevel: 'silent', build: { outDir: resolve(outDir) } });
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
  await run(process.execPath, [
    'tools/verify-site.mjs', resolve(outDir), '--preview', previewPr, previewHead, previewMerge, '--require-voice',
  ]);
  return { dir: resolve(outDir) };
}

async function serveSites(production, preview) {
  const sites = new Map([[productionScope, production], [previewScope, preview]]);
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      const scope = [...sites.keys()].find(candidate => pathname === candidate.slice(0, -1) || pathname.startsWith(candidate));
      if (!scope) {
        response.writeHead(404).end();
        return;
      }
      const asset = pathname.slice(scope.length) || 'index.html';
      if (!asset.split('/').every(part => /^[\w.-]+$/.test(part) && part !== '..' && part !== '.')) {
        response.writeHead(404).end();
        return;
      }
      const body = await readFile(join(sites.get(scope).dir, asset));
      response.writeHead(200, {
        'Cache-Control': asset === 'index.html' || asset === 'sw.js' ? 'no-store' : 'no-cache',
        'Content-Type': types[extname(asset)] ?? 'application/octet-stream',
      }).end(body);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  return {
    productionUrl: `http://127.0.0.1:${port}${productionScope}`,
    previewUrl: `http://127.0.0.1:${port}${previewScope}`,
    close() {
      return new Promise((done, reject) => {
        server.close(error => error ? reject(error) : done());
        server.closeAllConnections();
      });
    },
  };
}

async function waitReady(page) {
  await page.getByRole('heading', { name: 'Ready to play', exact: true }).waitFor();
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

async function answerVisibleNote(page) {
  const targetPitch = pitchClass((await page.locator('#challenge-title').textContent()).trim());
  const keys = page.getByRole('group', { name: 'On-screen piano', exact: true }).locator('button[data-note]');
  const numbers = await keys.evaluateAll(nodes => nodes.map(node => Number(node.dataset.note)));
  const target = numbers.find(note => note % 12 === targetPitch);
  assert.ok(target !== undefined);
  await page.locator(`button[data-note="${target}"]`).click();
  await page.locator('.feedback').filter({ hasText: /Clean|Assisted clear|Recovered/ }).waitFor();
}

test('plays preview recordings beside an installable production baseline', async t => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-preview-browser-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const production = await buildRelease(join(root, 'production'), 'Browser baseline');
  const voiceDir = await stageVoice(join(root, 'voice'));
  const preview = await buildPreview(join(root, 'preview'), voiceDir);
  const sites = await serveSites(production, preview);
  t.after(() => sites.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  t.after(() => context.close());
  const productionPage = await context.newPage();
  productionPage.setDefaultTimeout(12_000);
  await productionPage.goto(sites.productionUrl);
  await waitReady(productionPage);
  // The first install is ready before this page is controlled.
  await productionPage.getByText('Offline practice is ready.', { exact: true }).waitFor();
  await productionPage.reload();
  await waitReady(productionPage);
  await productionPage.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await productionPage.reload();
  await waitReady(productionPage);
  await context.setOffline(false);

  const previewPage = await context.newPage();
  previewPage.setDefaultTimeout(12_000);
  await previewPage.goto(sites.previewUrl);
  await waitReady(previewPage);
  assert.equal(await previewPage.locator('meta[name="keycraft-preview"]').getAttribute('content'), `${previewPr} ${previewHead} ${previewMerge}`);
  assert.equal(await previewPage.locator('meta[name="robots"]').getAttribute('content'), 'noindex');
  assert.equal(await previewPage.locator('link[rel="manifest"]').count(), 0);
  const previewText = await previewPage.locator('body').textContent();
  assert.match(previewText, /Preview/);
  assert.match(previewText, /shares browser data/i);
  assert.match(previewText, new RegExp(previewPr));
  assert.match(previewText, new RegExp(previewHead));
  assert.match(previewText, new RegExp(previewMerge));
  const registrations = await previewPage.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(registration => registration.scope));
  assert.deepEqual(registrations, [sites.productionUrl]);
  assert.equal(await previewPage.evaluate(() => Boolean(navigator.serviceWorker.controller)), false);
  const clipUrl = sites.previewUrl + opusName(fixtureOpus);
  const clipResponse = previewPage.waitForResponse(response => response.url() === clipUrl);
  await startNotesLesson(previewPage);
  assert.ok((await clipResponse).ok(), 'recording must be served under the preview path');
  await previewPage.getByText(/^Saved [1-9]\d*\/\d+ clips/).waitFor();
  await previewPage.getByRole('button', { name: 'Replay prompt', exact: true }).click();
  await previewPage.getByText('Recorded voice ready.', { exact: true }).waitFor();
  await answerVisibleNote(previewPage);
  assert.equal(await previewPage.getByText(/Offline practice is ready/).count(), 0);
});
