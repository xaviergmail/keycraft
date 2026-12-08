#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { voiceCatalog } from '../src/prompts.ts';
import { cleanReference, fail, openSite, referencesInCss, requireFile } from './site-files.mjs';
import { verifyPreview } from './verify-preview.mjs';
import { readVoiceIndex, verifyVoiceFiles } from './verify-voice.mjs';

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

function verify(directoryName, requireVoice) {
  const site = openSite(directoryName);
  const { root, allFiles, index, allowed } = site;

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

  const voice = readVoiceIndex(site, requireVoice);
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
  verifyVoiceFiles(site, voice, voiceCatalog);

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
  const requireVoice = options.at(-1) === '--require-voice';
  if (requireVoice) options.pop();
  if (options[0] === '--preview') {
    verifyPreview(directory, options.slice(1), { requireVoice, voiceCatalog });
  } else {
    if (options.length) {
      fail('Usage: node tools/verify-site.mjs <site> [--preview <pr> <head> <merge>] [--require-voice]');
    }
    verify(directory, requireVoice);
  }
} catch (error) {
  process.stderr.write(`Release verification failed: ${error.message}\n`);
  process.exitCode = 1;
}
