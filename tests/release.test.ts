import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'vite';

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

function verify(directory: string) {
  return spawnSync(process.execPath, ['tools/verify-site.mjs', directory], { encoding: 'utf8' });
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
