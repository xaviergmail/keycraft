#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { voiceCatalog } from '../src/prompts.ts';
import { isOggOpus, MAX_VOICE_CLIP_BYTES, MAX_VOICE_INDEX_BYTES, parseVoiceIndex, VOICE_INDEX_REF } from '../src/voice-index.ts';
import { cleanReference, fail, namedMeta, openSite, referencesInCss, requireFile } from './site-files.mjs';
import { verifyPreview } from './verify-preview.mjs';

const [directory, ...options] = process.argv.slice(2);

function parsePrecache(worker) {
  const match = worker.match(/const\s+PRECACHE\s*=\s*(\[[\s\S]*?\]);/);
  if (!match) fail('Versioned service worker has no generated precache list');
  try {
    const list = JSON.parse(match[1]);
    if (!Array.isArray(list) || list.some(entry => !Array.isArray(entry) || entry.length !== 2 ||
        typeof entry[0] !== 'string' || !/^[0-9a-f]{64}$/.test(entry[1]))) {
      fail('Invalid service worker precache list');
    }
    return list;
  } catch (error) {
    fail(`Invalid service worker precache JSON: ${error.message}`);
  }
}


function inspectVoiceIndex(root, index, allFiles, allowed, requiredVoice) {
  const metas = namedMeta(index, 'keycraft-voice-index');
  if (!metas.length) {
    if (requiredVoice) fail('Production release is missing the voice index');
    return undefined;
  }
  if (metas.length !== 1 || typeof metas[0].content !== 'string' || !VOICE_INDEX_REF.test(metas[0].content)) {
    fail('Invalid keycraft-voice-index reference');
  }
  const reference = metas[0].content;
  const name = cleanReference(reference, 'index.html');
  if (!/^assets\/voice-index\.[0-9a-f]{64}\.json$/.test(name)) fail(`Invalid voice index path: ${reference}`);
  const path = requireFile(root, name, 'voice index');
  const bytes = readFileSync(path);
  if (bytes.byteLength > MAX_VOICE_INDEX_BYTES) fail('Voice index exceeds the size limit');
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    fail(`Invalid voice index JSON: ${error.message}`);
  }
  let voice;
  try {
    voice = parseVoiceIndex(parsed);
  } catch (error) {
    fail(error.message);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (name !== `assets/voice-index.${digest}.json`) fail('Voice index filename does not match its content');
  if (!allFiles.includes(name)) fail(`Missing voice index: ${name}`);
  allowed.add(name);
  return { ...voice, name };
}

function verifyVoiceFiles(root, allFiles, allowed, cached, voice) {
  if (!voice) return;
  const expected = new Set(voice.clips.map(([, sha256]) => `voice/${sha256}.opus`));
  for (const name of allFiles.filter(file => file === 'voice' || file.startsWith('voice/'))) {
    if (!expected.has(name)) fail(`Unindexed or stale voice file: ${name}`);
  }
  const verified = new Set();
  for (const [text, sha256, expectedBytes] of voice.clips) {
    const name = `voice/${sha256}.opus`;
    if (verified.has(name)) {
      allowed.add(name);
      continue;
    }
    const bytes = readFileSync(requireFile(root, name, `voice clip for ${JSON.stringify(text)}`));
    if (bytes.byteLength !== expectedBytes || bytes.byteLength > MAX_VOICE_CLIP_BYTES) {
      fail(`Wrong voice clip length: ${name}`);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) fail(`Wrong voice clip digest: ${name}`);
    if (!isOggOpus(bytes)) fail(`Voice clip is not Ogg Opus: ${name}`);
    if (cached.has(name)) fail(`Voice clip must not be in the mandatory precache: ${name}`);
    verified.add(name);
    allowed.add(name);
  }
  const expectedCatalog = new Set(voiceCatalog());
  const actualCatalog = new Set(voice.clips.map(([text]) => text));
  for (const text of expectedCatalog) if (!actualCatalog.has(text)) fail(`Voice catalog is missing prompt: ${text}`);
  for (const text of actualCatalog) if (!expectedCatalog.has(text)) fail(`Voice catalog has unexpected prompt: ${text}`);
}

function verify(directoryName, requireVoice) {
  const { root, allFiles, index, allowed } = openSite(directoryName);

  const manifestName = [...allowed].find(name => name === 'manifest.webmanifest');
  if (!manifestName) fail('Entry HTML does not reference manifest.webmanifest');
  const manifest = JSON.parse(readFileSync(requireFile(root, manifestName, 'web manifest'), 'utf8'));
  if (manifest.start_url !== './' && manifest.start_url !== '.') fail(`Manifest start_url must stay inside this site: ${manifest.start_url}`);
  if (manifest.scope !== './' && manifest.scope !== '.') fail(`Manifest scope must stay inside this site: ${manifest.scope}`);
  if (manifest.display !== 'standalone') fail('Manifest must use standalone display mode');
  if (!Array.isArray(manifest.icons) || !manifest.icons.length) fail('Manifest has no install icons');
  for (const icon of manifest.icons) {
    if (!icon || typeof icon.src !== 'string') fail('Manifest contains an invalid icon');
    const target = cleanReference(icon.src, 'manifest.webmanifest');
    if (!target) fail(`Manifest icon is not a local asset: ${icon.src}`);
    requireFile(root, target, `manifest icon ${icon.src}`);
    allowed.add(target);
  }

  const voice = inspectVoiceIndex(root, index, allFiles, allowed, requireVoice);
  const required = new Set(allowed);
  const stableWorker = readFileSync(requireFile(root, 'sw.js', 'stable service worker'), 'utf8');
  new Script(stableWorker, { filename: 'sw.js' });
  allowed.add('sw.js');
  const workerRefs = [...stableWorker.matchAll(/importScripts\(\s*["']\.\/(sw\.([0-9a-f]{16})\.js)["']\s*\)/g)];
  if (workerRefs.length !== 1) fail('sw.js must import exactly one content-versioned worker');
  const [, versionedName, version] = workerRefs[0];
  requireFile(root, versionedName, 'versioned service worker');
  allowed.add(versionedName);
  const versionedWorker = readFileSync(join(root, versionedName), 'utf8');
  new Script(versionedWorker, { filename: versionedName });
  const workerVersion = versionedWorker.match(/^const VERSION = "([0-9a-f]{16})";$/m)?.[1];
  const stamps = index.match(/<meta\b[^>]*\sname\s*=\s*(?:"keycraft-release"|'keycraft-release'|keycraft-release(?=[\s/>]))[^>]*>/gi);
  if (workerVersion !== version || stamps?.length !== 1 || stamps[0] !== `<meta name="keycraft-release" content="${version}">`) {
    fail('Release ID mismatch between index.html and the service worker');
  }
  const cached = new Set();
  for (const [reference, expected] of parsePrecache(versionedWorker)) {
    const target = cleanReference(reference, versionedName);
    if (!target || cached.has(target) || target === 'sw.js' || target === versionedName) {
      fail(`Invalid or duplicate precache asset: ${reference}`);
    }
    if (/\.(?:[cm]?tsx?|map)$/i.test(target)) fail(`Raw source in release: ${target}`);
    if (target.startsWith('voice/')) fail(`Voice clip must not be in the mandatory precache: ${target}`);
    const asset = readFileSync(requireFile(root, target, `service worker precache ${reference}`));
    if (createHash('sha256').update(asset).digest('hex') !== expected) fail(`Wrong release content: ${target}`);
    cached.add(target);
    allowed.add(target);
  }
  for (const target of required) {
    if (!cached.has(target)) fail(`Required asset is not available offline: ${target}`);
  }
  verifyVoiceFiles(root, allFiles, allowed, cached, voice);

  for (const name of allFiles.filter(file => file.endsWith('.css'))) {
    const text = readFileSync(join(root, name), 'utf8');
    for (const reference of referencesInCss(text)) {
      const target = cleanReference(reference, name);
      if (!target) continue;
      requireFile(root, target, `CSS reference ${reference}`);
      if (!cached.has(target)) fail(`CSS asset is not available offline: ${target}`);
      allowed.add(target);
    }
  }

  const unapproved = allFiles.filter(name => !allowed.has(name)).sort();
  if (unapproved.length) fail(`Unapproved or stale release files: ${unapproved.join(', ')}`);
  process.stdout.write(`Verified KeyCraft release: ${allFiles.length} files, ${allowed.size} referenced assets.\n`);
}

try {
  if (options[0] === '--preview') {
    verifyPreview(directory, options.slice(1));
  } else {
    const requireVoice = options.length === 1 && options[0] === '--require-voice';
    if (options.length && !requireVoice) {
      fail('Usage: node tools/verify-site.mjs <site> [--require-voice | --preview <pr> <head> <merge>]');
    }
    verify(directory, requireVoice);
  }
} catch (error) {
  process.stderr.write(`Release verification failed: ${error.message}\n`);
  process.exitCode = 1;
}
