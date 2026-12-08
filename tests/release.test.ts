import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'vite';
import { parseVoiceIndex } from '../src/voice-index.ts';
import { voiceCatalog } from '../src/prompts.ts';
import { fixtureOpus } from './fixtures/opus.mjs';

const version = '0123456789abcdef';
const workerName = `sw.${version}.js`;

async function release(extra: Record<string, string> = {}, {
  htmlVersion = version, workerVersion = version, script = './app.js',
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'keycraft-release-'));
  const files = {
    'index.html': `<meta name="keycraft-release" content="${htmlVersion}"><link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./icon.svg"><script src="${script}"></script>`,
    'app.js': 'console.log("offline");',
    'manifest.webmanifest': JSON.stringify({ start_url: './', scope: './', display: 'standalone', icons: [{ src: './icon.svg' }] }),
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
  const precache = JSON.stringify(Object.entries(files).map(([name, content]) => [
    `./${name}`, createHash('sha256').update(content).digest('hex'),
  ]));
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  await writeFile(join(directory, 'sw.js'), `importScripts('./${workerName}');`);
  await writeFile(join(directory, workerName), `const VERSION = "${workerVersion}";\nconst PRECACHE = ${precache};`);
  for (const [name, content] of Object.entries(extra)) await writeFile(join(directory, name), content);
  return directory;
}

const previewMetadata = { pr: '12', head: 'a'.repeat(40), merge: 'b'.repeat(40) };
const previewArgs = [previewMetadata.pr, previewMetadata.head, previewMetadata.merge];

async function previewRelease(extra: Record<string, string | Buffer> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'keycraft-preview-'));
  const files = {
    'index.html': `<meta name="robots" content="noindex"><meta name="keycraft-preview" content="${previewArgs.join(' ')}"><script src="./app.js"></script><link rel="stylesheet" href="./app.css">`,
    'app.js': 'console.log("preview");',
    'app.css': '.preview { color: red; }',
  };
  for (const [name, content] of Object.entries({ ...files, ...extra })) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), content);
  }
  return directory;
}

const clipDigest = createHash('sha256').update(fixtureOpus).digest('hex');

function fixtureIndex(texts: readonly string[], attribution = 'Private test fixture') {
  return {
    schema: 1, profile: 'c'.repeat(64), attribution,
    totalBytes: texts.length * fixtureOpus.byteLength,
    clips: texts.map(text => [text, clipDigest, fixtureOpus.byteLength]),
  };
}

async function voiceRelease(texts = [...voiceCatalog()]) {
  const directory = await mkdtemp(join(tmpdir(), 'keycraft-voice-release-'));
  const index = fixtureIndex(texts);
  const indexBytes = Buffer.from(JSON.stringify(index));
  const indexName = `assets/voice-index.${createHash('sha256').update(indexBytes).digest('hex')}.json`;
  const files = {
    'index.html': `<meta name="keycraft-release" content="${version}"><meta name="keycraft-voice-index" content="./${indexName}"><link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./icon.svg"><script src="./app.js"></script>`,
    'app.js': 'console.log("offline");',
    'manifest.webmanifest': JSON.stringify({ start_url: './', scope: './', display: 'standalone', icons: [{ src: './icon.svg' }] }),
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
  const precacheFiles = { ...files, [indexName]: indexBytes };
  const precache = JSON.stringify(Object.entries(precacheFiles).map(([name, content]) => [
    `./${name}`, createHash('sha256').update(content).digest('hex'),
  ]));
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  await mkdir(join(directory, 'assets'));
  await mkdir(join(directory, 'voice'));
  await writeFile(join(directory, indexName), indexBytes);
  await writeFile(join(directory, 'voice', `${clipDigest}.opus`), fixtureOpus);
  await writeFile(join(directory, 'sw.js'), `importScripts('./${workerName}');`);
  await writeFile(join(directory, workerName), `const VERSION = "${version}";\nconst PRECACHE = ${precache};`);
  return directory;
}

function verify(directory: string, ...args: string[]) {
  return spawnSync(process.execPath, ['tools/verify-site.mjs', directory, ...args], { encoding: 'utf8' });
}

test('verifies a complete local release closure', async () => {
  const directory = await release();
  try {
    const result = verify(directory);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects mismatched release IDs even when all precache digests agree', async () => {
  const other = 'fedcba9876543210';
  for (const ids of [{ htmlVersion: other }, { workerVersion: other }]) {
    const directory = await release({}, ids);
    try {
      const result = verify(directory);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Release ID mismatch/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test('an HTML-only edit changes the release ID and precache digest of the emitted shell', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-html-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  async function variant(marker: string) {
    const outDir = join(root, marker);
    await build({
      logLevel: 'silent',
      build: { outDir },
      plugins: [{ name: 'test-html-variant', transformIndexHtml: html => html.replace('</title>', ` ${marker}</title>`) }],
    });
    const result = verify(outDir);
    assert.equal(result.status, 0, result.stderr);
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    assert.ok(html.includes(` ${marker}</title>`));
    const id = html.match(/name="keycraft-release" content="([0-9a-f]{16})"/)![1];
    const worker = await readFile(join(outDir, `sw.${id}.js`), 'utf8');
    const precache = new Map<string, string>(JSON.parse(worker.match(/const PRECACHE = (\[.*\]);/)![1]));
    const digest = precache.get('./index.html');
    assert.equal(digest, createHash('sha256').update(html).digest('hex'));
    precache.delete('./index.html');
    return { id, digest, precache };
  }

  const first = await variant('First');
  const second = await variant('Second');
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.digest, second.digest);
  assert.deepEqual(first.precache, second.precache);
});

test('rejects stale files and escaped references', async () => {
  const stale = await release({ 'old-hash.js': 'stale' });
  try {
    assert.notEqual(verify(stale).status, 0);
  } finally {
    await rm(stale, { recursive: true, force: true });
  }

  const escaped = await release();
  try {
    await writeFile(join(escaped, 'index.html'), '<link rel="manifest" href="../manifest.webmanifest">');
    assert.notEqual(verify(escaped).status, 0);
  } finally {
    await rm(escaped, { recursive: true, force: true });
  }
});

test('rejects an absolute project URL even if the asset exists and the shell digest matches', async t => {
  const directory = await release({}, { script: '/keycraft/app.js' });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = verify(directory);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /absolute asset reference: \/keycraft\/app\.js/);
});

test('rejects an asset served from a different build and a missing cached dependency', async () => {
  const mixed = await release({ 'app.js': 'not this build' });
  try {
    assert.match(verify(mixed).stderr, /Wrong release content: app.js/);
    await rm(join(mixed, 'app.js'));
    assert.match(verify(mixed).stderr, /Missing HTML reference/);
  } finally {
    await rm(mixed, { recursive: true, force: true });
  }
});

test('rejects a precache worker that the browser cannot parse', async () => {
  const invalid = await release({ [workerName]: 'const PRECACHE = []; path.replace(/^/+/, \"\");' });
  try {
    assert.notEqual(verify(invalid).status, 0);
    assert.match(verify(invalid).stderr, /regular expression|Unexpected token/);
  } finally {
    await rm(invalid, { recursive: true, force: true });
  }
});

test('verifies an online-only preview closure with exact revision metadata', async () => {
  const directory = await previewRelease();
  try {
    const result = verify(directory, '--preview', ...previewArgs);
    assert.equal(result.status, 0, result.stderr);
    assert.match(verify(directory, '--preview', ...previewArgs, '--require-voice').stderr, /Missing required voice index/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects preview references, install files, media, models, and raw sources', async () => {
  const cases: Array<{ name: string; html?: string; extra?: Record<string, string> }> = [
    { name: 'missing relative asset', html: '<script src="./missing.js"></script>' },
    { name: 'external asset', html: '<script src="https://example.test/app.js"></script>' },
    { name: 'escaped asset', html: '<script src="../app.js"></script>' },
    { name: 'install manifest', extra: { 'manifest.webmanifest': '{}' } },
    { name: 'unreferenced voice index', extra: { [`assets/voice-index.${'a'.repeat(64)}.json`]: '{}' } },
    { name: 'model input', extra: { 'assets/model.onnx': 'model' } },
    { name: 'raw source', extra: { 'assets/source.ts': 'source' } },
    { name: 'unindexed audio', extra: { 'voice/test.opus': 'audio' } },
    { name: 'stale worker', extra: { 'sw.js': 'worker' } },
  ];
  for (const candidate of cases) {
    const directory = await previewRelease(candidate.extra);
    try {
      if (candidate.html) await writeFile(join(directory, 'index.html'), `<meta name="robots" content="noindex"><meta name="keycraft-preview" content="${previewArgs.join(' ')}">${candidate.html}`);
      const result = verify(directory, '--preview', ...previewArgs);
      assert.notEqual(result.status, 0, candidate.name);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test('checks a preview pack against its own revision and verifies static clips independently before publishing', async t => {
  const site = await previewRelease();
  t.after(() => rm(site, { recursive: true, force: true }));
  const htmlPath = join(site, 'index.html');
  const html = await readFile(htmlPath, 'utf8');
  await mkdir(join(site, 'assets'));
  await mkdir(join(site, 'voice'));
  const clip = join(site, 'voice', `${clipDigest}.opus`);
  await writeFile(clip, fixtureOpus);

  async function publishIndex(texts: string[]) {
    const bytes = JSON.stringify(fixtureIndex(texts));
    const name = `assets/voice-index.${createHash('sha256').update(bytes).digest('hex')}.json`;
    const path = join(site, name);
    await writeFile(path, bytes);
    await writeFile(htmlPath, `<meta name="keycraft-voice-index" content="./${name}">${html}`);
    return path;
  }

  const verifyBuild = () => verify(site, '--preview', ...previewArgs, '--require-voice');
  const verifyPublisher = () => spawnSync(process.execPath, ['tools/verify-preview.mjs', site, ...previewArgs], { encoding: 'utf8' });
  const texts = [...voiceCatalog()];
  const partial = await publishIndex(texts.slice(1));
  assert.match(verifyBuild().stderr, /Voice catalog is missing prompt/);
  await rm(partial);
  await publishIndex(texts);
  const checked = verifyBuild();
  assert.equal(checked.status, 0, checked.stderr);
  const published = verifyPublisher();
  assert.equal(published.status, 0, published.stderr);

  const stale = join(site, 'voice', 'stale.opus');
  await writeFile(stale, fixtureOpus);
  assert.match(verifyPublisher().stderr, /Unindexed or stale voice file/);
  await rm(stale);
  const altered = Buffer.from(fixtureOpus);
  altered[altered.length - 1] ^= 1;
  await writeFile(clip, altered);
  assert.match(verifyPublisher().stderr, /Wrong voice clip digest/);
  await rm(clip);
  assert.match(verifyPublisher().stderr, /Missing voice clip/);
});

test('verifies a complete required voice catalog with deduplicated clips', async () => {
  const directory = await voiceRelease();
  try {
    const result = verify(directory, '--require-voice');
    assert.equal(result.status, 0, result.stderr);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('binds the voice index to the release without precaching audio', async t => {
  const root = await mkdtemp(join(tmpdir(), 'keycraft-voice-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const voiceDir = join(root, 'voice');
  await mkdir(voiceDir);
  await writeFile(join(voiceDir, `${clipDigest}.opus`), fixtureOpus);
  const texts = [...voiceCatalog()];
  const previous = process.env.KEYCRAFT_VOICE_DIR;
  process.env.KEYCRAFT_VOICE_DIR = voiceDir;
  const ids: string[] = [];
  try {
    for (const attribution of ['Test recording', 'Revised test credit']) {
      const outDir = join(root, String(ids.length));
      await writeFile(join(voiceDir, 'index.json'), JSON.stringify(fixtureIndex(texts, attribution)));
      await build({ logLevel: 'silent', build: { outDir } });
      const result = verify(outDir, '--require-voice');
      assert.equal(result.status, 0, result.stderr);
      const html = await readFile(join(outDir, 'index.html'), 'utf8');
      const id = html.match(/name="keycraft-release" content="([0-9a-f]{16})"/)![1];
      const indexRef = html.match(/name="keycraft-voice-index" content="([^"]+)"/)![1];
      const worker = await readFile(join(outDir, `sw.${id}.js`), 'utf8');
      const precache: [string, string][] = JSON.parse(worker.match(/const PRECACHE = (\[.*\]);/)![1]);
      assert.ok(precache.some(([url]) => url === indexRef));
      assert.ok(precache.every(([url]) => !url.startsWith('./voice/')));
      ids.push(id);
    }
  } finally {
    if (previous === undefined) delete process.env.KEYCRAFT_VOICE_DIR;
    else process.env.KEYCRAFT_VOICE_DIR = previous;
  }
  assert.notEqual(ids[0], ids[1]);
});

test('refuses missing prompts, stale audio, and tampered clips', async t => {
  const partial = await voiceRelease([...voiceCatalog()].slice(1));
  const site = await voiceRelease();
  t.after(async () => { await Promise.all([partial, site].map(dir => rm(dir, { recursive: true, force: true }))); });
  assert.match(verify(partial, '--require-voice').stderr, /catalog is missing prompt/);
  const extra = join(site, 'voice', 'stale.opus');
  await writeFile(extra, fixtureOpus);
  assert.match(verify(site, '--require-voice').stderr, /Unindexed or stale voice file/);
  await rm(extra);
  const clip = join(site, 'voice', `${clipDigest}.opus`);
  const altered = Buffer.from(fixtureOpus);
  altered[altered.length - 1] ^= 1;
  await writeFile(clip, altered);
  assert.match(verify(site, '--require-voice').stderr, /Wrong voice clip digest/);
  await rm(clip);
  assert.match(verify(site, '--require-voice').stderr, /Missing voice clip/);
});

test('parses shared voice indexes and permits one rendered clip for aliases', () => {
  const digest = 'a'.repeat(64);
  const parsed = parseVoiceIndex({
    schema: 1,
    profile: 'b'.repeat(64),
    attribution: 'Private test fixture',
    totalBytes: 8,
    clips: [['A', digest, 4], ['A sharp', digest, 4]],
  });
  assert.equal(parsed.clips.length, 2);
  assert.throws(() => parseVoiceIndex({
    ...parsed,
    clips: [['A', digest, 4], ['A', digest, 4]],
    totalBytes: 8,
  }), /duplicate prompt text/);
  assert.throws(() => parseVoiceIndex({
    ...parsed,
    clips: [['A', digest, 4], ['A sharp', digest, 5]],
    totalBytes: 9,
  }), /conflicting byte counts/);
});
