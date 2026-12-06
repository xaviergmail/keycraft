import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isOggOpus, MAX_VOICE_CLIP_BYTES, MAX_VOICE_INDEX_BYTES, parseVoiceIndex, VOICE_INDEX_REF } from '../src/voice-index.ts';

const STATIC_FILES = ['manifest.webmanifest', 'icon.svg', 'icon-192.svg', 'icon-512.svg'];
const GIT_SHA = /^[0-9a-f]{40}$/;

function previewMetadata() {
  const pr = process.env.KEYCRAFT_PREVIEW_PR;
  const head = process.env.KEYCRAFT_PREVIEW_HEAD;
  const merge = process.env.KEYCRAFT_PREVIEW_MERGE;
  if (!/^[1-9]\d*$/.test(pr ?? '') || !Number.isSafeInteger(Number(pr))) {
    throw new Error('KEYCRAFT_PREVIEW_PR must be a positive safe integer');
  }
  if (!GIT_SHA.test(head ?? '') || !GIT_SHA.test(merge ?? '')) {
    throw new Error('KEYCRAFT_PREVIEW_HEAD and KEYCRAFT_PREVIEW_MERGE must be lowercase 40-character Git SHAs');
  }
  return { pr, head, merge };
}

function readVoiceCatalog(directory) {
  if (!directory) return undefined;
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Voice staging directory does not exist: ${directory}`);
  }
  const indexPath = join(directory, 'index.json');
  if (!lstatSync(indexPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Voice staging directory is missing index.json: ${directory}`);
  }
  const indexBytes = readFileSync(indexPath);
  if (indexBytes.byteLength > MAX_VOICE_INDEX_BYTES) {
    throw new Error('Voice index exceeds the size limit');
  }
  let parsed;
  try {
    parsed = JSON.parse(indexBytes.toString('utf8'));
  } catch (error) {
    throw new Error(`Voice index is not valid JSON: ${error.message}`);
  }
  const index = parseVoiceIndex(parsed);
  const indexHash = createHash('sha256').update(indexBytes).digest('hex');
  const indexName = `assets/voice-index.${indexHash}.json`;
  if (!VOICE_INDEX_REF.test(`./${indexName}`)) throw new Error('Generated voice index reference is invalid');

  const expected = new Set(['index.json', ...index.clips.map(([, sha256]) => `${sha256}.opus`)]);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !expected.has(entry.name)) {
      throw new Error(`Unexpected voice staging entry: ${entry.name}`);
    }
  }
  const clipsByDigest = new Map();
  for (const [, sha256, expectedBytes] of index.clips) {
    const existing = clipsByDigest.get(sha256);
    if (existing) {
      if (existing.expectedBytes !== expectedBytes) {
        throw new Error(`Voice index gives conflicting lengths for ${sha256}.opus`);
      }
      continue;
    }
    const path = join(directory, `${sha256}.opus`);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Voice staging directory is missing ${sha256}.opus`);
    }
    const bytes = readFileSync(path);
    if (bytes.byteLength !== expectedBytes || bytes.byteLength > MAX_VOICE_CLIP_BYTES) {
      throw new Error(`Voice clip has the wrong length: ${sha256}.opus`);
    }
    if (!isOggOpus(bytes)) throw new Error(`Voice clip is not Ogg Opus: ${sha256}.opus`);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error(`Voice clip has the wrong digest: ${sha256}.opus`);
    }
    clipsByDigest.set(sha256, { name: `voice/${sha256}.opus`, bytes, expectedBytes });
  }
  return { indexName, indexBytes, clips: [...clipsByDigest.values()] };
}

function normaliseAssetPath(name) {
  const clean = name.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!clean || clean === '.' || clean.split('/').some(part => part === '..')) {
    throw new Error(`PWA asset escapes the output scope: ${name}`);
  }
  return `./${clean}`;
}

function serviceWorker(version, assets) {
  const precache = JSON.stringify(assets);
  return `/* KeyCraft offline worker ${version} */
const VERSION = ${JSON.stringify(version)};
const PRECACHE = ${precache};
const CACHE_PREFIX = 'keycraft-pwa-';
const scopePath = encodeURIComponent(new URL(self.registration.scope).pathname);
const CACHE_NAME = CACHE_PREFIX + scopePath + '-' + VERSION;
const OWNED_PREFIX = CACHE_PREFIX + scopePath + '-';

function inScope(request) {
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
}

function relativePath(request) {
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  return url.pathname.slice(scope.pathname.length);
}

function immutableAsset(request) {
  return inScope(request) && relativePath(request).startsWith('assets/');
}

async function selectedMatch(request) {
  const cache = await caches.open(CACHE_NAME);
  return cache.match(request, { ignoreSearch: true });
}

async function oldImmutableMatch(request) {
  if (!immutableAsset(request)) return undefined;
  const names = await caches.keys();
  for (const name of names) {
    if (!name.startsWith(OWNED_PREFIX) || name === CACHE_NAME) continue;
    const cache = await caches.open(name);
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
  return undefined;
}

async function scopedClients() {
  const scope = new URL(self.registration.scope);
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  return clients.filter(client => {
    try {
      const url = new URL(client.url);
      return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
    } catch {
      return false;
    }
  });
}

async function tellClients(message) {
  for (const client of await scopedClients()) client.postMessage({ ...message, version: VERSION });
}

async function removeOldCaches() {
  if ((await scopedClients()).length) return;
  const names = await caches.keys();
  await Promise.all(names.filter(name => name.startsWith(OWNED_PREFIX) && name !== CACHE_NAME).map(name => caches.delete(name)));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // A deployment can switch releases while this worker downloads its shell.
    // Verify all responses before making this generation eligible to activate.
    const entries = await Promise.all(PRECACHE.map(async ([path, expected]) => {
      const request = new Request(new URL(path, self.registration.scope), { cache: 'reload' });
      const response = await fetch(request);
      if (!response.ok || response.redirected) throw new Error('Missing release asset: ' + path);
      const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
      let actual = '';
      for (const byte of new Uint8Array(digest)) actual += byte.toString(16).padStart(2, '0');
      if (actual !== expected) throw new Error('Wrong release asset: ' + path);
      return [request, response];
    }));
    const cache = await caches.open(CACHE_NAME);
    for (const [request, response] of entries) await cache.put(request, response);
    await tellClients({ type: 'KEYCRAFT_UPDATE_READY' });
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // No clients.claim(): existing tabs keep their old generation until their
    // own safe navigation. Old caches are removed only when no scoped tab can need them.
    await removeOldCaches();
    await tellClients({ type: 'KEYCRAFT_OFFLINE_READY' });
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'KEYCRAFT_ACTIVATE') {
    event.waitUntil(self.skipWaiting());
  } else if (event.data?.type === 'KEYCRAFT_STATUS') {
    if (event.ports[0]) {
      event.ports[0].postMessage({ type: 'KEYCRAFT_RELEASE', version: VERSION, scope: self.registration.scope });
    } else {
      event.waitUntil(tellClients({ type: 'KEYCRAFT_OFFLINE_READY' }));
    }
  }
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !inScope(request)) return;
  event.respondWith((async () => {
    const lookup = request.mode === 'navigate' && relativePath(request) === ''
      ? new URL('./index.html', self.registration.scope).href
      : request;
    return await selectedMatch(lookup) ?? await oldImmutableMatch(request) ?? fetch(request);
  })());
});
`;
}

/** @returns {import('vite').Plugin} */
export function pwa() {
  let preview = false;
  let metadata;
  let publicDir;
  return {
    name: 'keycraft-pwa',
    apply: 'build',
    configResolved(config) {
      preview = config.mode === 'pr-preview';
      publicDir = config.publicDir || join(config.root, 'public');
      if (preview) metadata = previewMetadata();
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const html = bundle['index.html'];
        if (html?.type !== 'asset' || typeof html.source !== 'string' || !html.source.includes('</head>')) {
          throw new Error('Cannot stamp the KeyCraft release ID: missing index.html head');
        }
        if (preview) {
          for (const name of Object.keys(bundle)) {
            if (/^(?:manifest\.webmanifest|icon(?:-\d+)?\.svg|sw(?:\.[0-9a-f]{16})?\.js)$/.test(name)) delete bundle[name];
          }
          html.source = html.source
            .replace(/\s*<link\b[^>]*\brel=["']manifest["'][^>]*>/gi, '')
            .replace(/\s*<link\b[^>]*\brel=["'](?:icon|shortcut icon)["'][^>]*>/gi, '')
            .replace(
              '</head>',
              `  <meta name="robots" content="noindex">\n  <meta name="keycraft-preview" content="${metadata.pr} ${metadata.head} ${metadata.merge}">\n</head>`,
            );
          return;
        }

        const bundleNames = Object.keys(bundle).filter(name => !name.startsWith('voice/'));
        const voice = readVoiceCatalog(process.env.KEYCRAFT_VOICE_DIR);
        const generated = new Map();
        if (voice) {
          this.emitFile({ type: 'asset', fileName: voice.indexName, source: voice.indexBytes });
          generated.set(voice.indexName, voice.indexBytes);
          for (const clip of voice.clips) {
            this.emitFile({ type: 'asset', fileName: clip.name, source: clip.bytes });
          }
          const reference = `./${voice.indexName}`;
          html.source = html.source.replace('</head>', `  <meta name="keycraft-voice-index" content="${reference}">\n</head>`);
        }

        const names = [...new Set([...bundleNames, ...STATIC_FILES, ...(voice ? [voice.indexName] : [])])].sort();
        const assets = names.map(name => {
          const entry = bundle[name];
          const content = generated.get(name) ?? (entry
            ? (entry.type === 'chunk' ? entry.code : entry.source)
            : readFileSync(join(publicDir, name)));
          const hash = createHash('sha256').update(content).digest('hex');
          return [normaliseAssetPath(name), hash];
        });
        const version = createHash('sha256').update(serviceWorker('', assets)).digest('hex').slice(0, 16);
        // Derive the ID before stamping, then verify the exact HTML bytes we publish.
        html.source = html.source.replace('</head>', `  <meta name="keycraft-release" content="${version}">\n</head>`);
        assets[names.indexOf('index.html')][1] = createHash('sha256').update(html.source).digest('hex');
        const versionedName = `sw.${version}.js`;
        this.emitFile({ type: 'asset', fileName: versionedName, source: serviceWorker(version, assets) });
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: `/* KeyCraft stable worker entry ${version} */\nimportScripts('./${versionedName}');\n`,
        });
      },
    },
  };
}
