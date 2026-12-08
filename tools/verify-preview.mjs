#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanReference, fail, namedMeta, openSite, referencesInCss, requireFile } from './site-files.mjs';
import { readVoiceIndex, verifyVoiceFiles } from './verify-voice.mjs';

export function verifyPreview(directory, args, { requireVoice = false, voiceCatalog } = {}) {
  const [pr, head, merge] = args;
  if (!directory || args.length !== 3 || !/^[1-9]\d*$/.test(pr) || !Number.isSafeInteger(Number(pr)) ||
      !/^[0-9a-f]{40}$/.test(head) || !/^[0-9a-f]{40}$/.test(merge)) {
    fail('Usage: node tools/verify-site.mjs <site> --preview <pr> <head> <merge> [--require-voice]');
  }
  const site = openSite(directory);
  const { root, allFiles, index, allowed } = site;
  const preview = namedMeta(index, 'keycraft-preview');
  if (preview.length !== 1 || preview[0].content !== `${pr} ${head} ${merge}`) {
    fail('Preview metadata does not match the requested PR and revisions');
  }
  const robots = namedMeta(index, 'robots');
  if (robots.length !== 1 || robots[0].content !== 'noindex') fail('Preview must be marked noindex');
  if (namedMeta(index, 'keycraft-release').length) fail('Preview must not contain a production release stamp');
  const voice = readVoiceIndex(site, requireVoice);
  const voiceClips = verifyVoiceFiles(site, voice, voiceCatalog);

  const install = /(?:^|\/)(?:manifest\.webmanifest|sw(?:\.[0-9a-f]{16})?\.js|icon(?:-\d+)?\.svg)$/i;
  const forbiddenType = /\.(?:map|tsx?|[cm]ts|svelte|vue|onnx|bin|gguf|safetensors|pt|pth|ckpt|pb|tflite|wav|ogg|opus|mp3|m4a|aac|aiff|oga|mka|flac|webm)$/i;
  if (!voice && existsSync(join(root, 'voice'))) fail('Unindexed or stale voice file: voice/');
  for (const name of allFiles) {
    if (install.test(name)) fail(`Preview contains an install artifact: ${name}`);
    if (forbiddenType.test(name) && !voiceClips.has(name)) fail(`Preview contains a disallowed file: ${name}`);
    if (!name.endsWith('.css')) continue;
    for (const reference of referencesInCss(readFileSync(join(root, name), 'utf8'))) {
      const target = cleanReference(reference, name);
      if (!target) continue;
      requireFile(root, target, `CSS reference ${reference}`);
      allowed.add(target);
    }
  }
  const unapproved = allFiles.filter(name => !allowed.has(name)).sort();
  if (unapproved.length) fail(`Unapproved or stale preview files: ${unapproved.join(', ')}`);
  process.stdout.write(`Verified KeyCraft preview: ${allFiles.length} files, ${allowed.size} referenced assets.\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [, , directory, ...args] = process.argv;
  try {
    verifyPreview(directory, args);
  } catch (error) {
    process.stderr.write(`Preview verification failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
