#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Script } from 'node:vm';
import { voiceCatalog } from '../src/prompts.ts';
import { isOggOpus, MAX_VOICE_CLIP_BYTES, MAX_VOICE_INDEX_BYTES, parseVoiceIndex, VOICE_INDEX_REF } from '../src/voice-index.ts';

const [directory, ...options] = process.argv.slice(2);
let preview;
let requireVoice = false;

function parseOptions(args) {
  if (!args.length) return {};
  if (args[0] === '--preview') {
    if (args.length !== 4 || !/^[1-9]\d*$/.test(args[1]) || !Number.isSafeInteger(Number(args[1])) ||
        !/^[0-9a-f]{40}$/.test(args[2]) || !/^[0-9a-f]{40}$/.test(args[3])) {
      fail('Usage: node tools/verify-site.mjs <site> --preview <pr> <head> <merge>');
    }
    return { preview: { pr: args[1], head: args[2], merge: args[3] } };
  }
  if (args.length === 1 && args[0] === '--require-voice') return { requireVoice: true };
  fail('Usage: node tools/verify-site.mjs <site> [--require-voice | --preview <pr> <head> <merge>]');
}

function fail(message) {
  throw new Error(message);
}

function filesUnder(root, current = root) {
  const files = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(root, path));
    else if (entry.isFile()) files.push(relative(root, path).replaceAll(sep, '/'));
    else fail(`Unsupported entry in release: ${relative(root, path)}`);
  }
  return files;
}

function cleanReference(reference, fromFile) {
  if (!reference || reference.startsWith('#') || reference.startsWith('data:')) return undefined;
  if (/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(reference.trimStart())) fail(`External or absolute asset reference: ${reference}`);
  const sentinel = 'https://keycraft.invalid/keycraft/';
  const base = new URL(fromFile, sentinel);
  let resolved;
  try {
    resolved = new URL(reference, base);
  } catch {
    fail(`Invalid asset reference: ${reference}`);
  }
  let pathname;
  try {
    pathname = decodeURIComponent(resolved.pathname);
  } catch {
    fail(`Invalid escaped asset reference: ${reference}`);
  }
  if (resolved.origin !== base.origin || !pathname.startsWith('/keycraft/')) fail(`Escaped asset reference: ${reference}`);
  const candidate = pathname.slice('/keycraft/'.length);
  return candidate || 'index.html';
}

function requireFile(root, name, context) {
  const target = resolve(root, name);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (target !== root && !target.startsWith(rootPrefix)) fail(`Asset escapes release: ${context}`);
  if (!existsSync(target) || !lstatSync(target).isFile()) fail(`Missing ${context}: ${name}`);
  return target;
}

function referencesInHtml(text) {
  const references = [];
  const pattern = /\b(?:src|href)=(["'])(.*?)\1/gi;
  for (const match of text.matchAll(pattern)) references.push(match[2]);
  return references;
}

function referencesInCss(text) {
  const references = [];
  const pattern = /url\(\s*(["']?)(.*?)\1\s*\)/gi;
  for (const match of text.matchAll(pattern)) references.push(match[2]);
  return references;
}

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

function namedMeta(text, name) {
  const result = [];
  for (const match of text.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const nameMatch = tag.match(/\bname\s*=\s*(["'])(.*?)\1/i);
    if (nameMatch?.[2] !== name) continue;
    const content = tag.match(/\bcontent\s*=\s*(["'])(.*?)\1/i)?.[2];
    result.push({ tag, content });
  }
  return result;
}

function verifyPreviewMeta(index, expected) {
  const previewMeta = namedMeta(index, 'keycraft-preview');
  if (previewMeta.length !== 1 || previewMeta[0].content !== `${expected.pr} ${expected.head} ${expected.merge}`) {
    fail('Preview metadata does not match the requested PR and revisions');
  }
  const robots = namedMeta(index, 'robots');
  if (robots.length !== 1 || robots[0].content !== 'noindex') fail('Preview must be marked noindex');
  if (namedMeta(index, 'keycraft-release').length) fail('Preview must not contain a production release stamp');
  if (namedMeta(index, 'keycraft-voice-index').length) fail('Preview must not contain a voice catalog');
}

function rejectPreviewFiles(allFiles) {
  const forbidden = /(?:^|\/)(?:manifest\.webmanifest|sw(?:\.[0-9a-f]{16})?\.js|icon(?:-\d+)?\.svg)$/i;
  const forbiddenType = /\.(?:map|tsx?|[cm]ts|svelte|vue|onnx|bin|gguf|safetensors|pt|pth|ckpt|pb|tflite|wav|ogg|opus|mp3|m4a|aac|aiff|oga|mka|flac|webm)$/i;
  for (const name of allFiles) {
    if (forbidden.test(name)) fail(`Preview contains an install artifact: ${name}`);
    if (forbiddenType.test(name)) fail(`Preview contains a disallowed file: ${name}`);
    if (name === 'voice' || name.startsWith('voice/') || /(?:^|\/)voice-index\.[0-9a-f]{64}\.json$/i.test(name)) {
      fail(`Preview contains narration assets: ${name}`);
    }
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

function verify(directoryName) {
  if (!directoryName) fail('Usage: node tools/verify-site.mjs <site-directory>');
  const root = resolve(directoryName);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) fail(`Release directory does not exist: ${directoryName}`);
  const allFiles = filesUnder(root);
  if (!allFiles.length) fail('Release directory is empty');

  const allowed = new Set(['index.html']);
  const index = readFileSync(requireFile(root, 'index.html', 'entry HTML'), 'utf8');
  for (const reference of referencesInHtml(index)) {
    const target = cleanReference(reference, 'index.html');
    if (target) {
      requireFile(root, target, `HTML reference ${reference}`);
      allowed.add(target);
    }
  }

  if (preview) {
    verifyPreviewMeta(index, preview);
    rejectPreviewFiles(allFiles);
    if (existsSync(join(root, 'voice'))) fail('Preview contains narration assets: voice/');
    for (const name of allFiles.filter(file => file.endsWith('.css'))) {
      const text = readFileSync(join(root, name), 'utf8');
      for (const reference of referencesInCss(text)) {
        const target = cleanReference(reference, name);
        if (!target) continue;
        requireFile(root, target, `CSS reference ${reference}`);
        allowed.add(target);
      }
    }
    const unapproved = allFiles.filter(name => !allowed.has(name)).sort();
    if (unapproved.length) fail(`Unapproved or stale preview files: ${unapproved.join(', ')}`);
    process.stdout.write(`Verified KeyCraft preview: ${allFiles.length} files, ${allowed.size} referenced assets.\n`);
    return;
  }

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
  ({ preview, requireVoice } = parseOptions(options));
  verify(directory);
} catch (error) {
  process.stderr.write(`Release verification failed: ${error.message}\n`);
  process.exitCode = 1;
}
