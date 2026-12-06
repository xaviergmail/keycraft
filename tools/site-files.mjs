import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export function fail(message) {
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

export function cleanReference(reference, fromFile) {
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
  return pathname.slice('/keycraft/'.length) || 'index.html';
}

export function requireFile(root, name, context) {
  const target = resolve(root, name);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (target !== root && !target.startsWith(rootPrefix)) fail(`Asset escapes release: ${context}`);
  if (!existsSync(target) || !lstatSync(target).isFile()) fail(`Missing ${context}: ${name}`);
  return target;
}

export function referencesInCss(text) {
  const references = [];
  for (const match of text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) references.push(match[2]);
  return references;
}

export function namedMeta(text, name) {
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

export function openSite(directory) {
  if (!directory) fail('Usage: node tools/verify-site.mjs <site-directory>');
  const root = resolve(directory);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) fail(`Release directory does not exist: ${directory}`);
  const allFiles = filesUnder(root);
  if (!allFiles.length) fail('Release directory is empty');
  const allowed = new Set(['index.html']);
  const index = readFileSync(requireFile(root, 'index.html', 'entry HTML'), 'utf8');
  for (const [, , reference] of index.matchAll(/\b(?:src|href)=(["'])(.*?)\1/gi)) {
    const target = cleanReference(reference, 'index.html');
    if (target) {
      requireFile(root, target, `HTML reference ${reference}`);
      allowed.add(target);
    }
  }
  return { root, allFiles, index, allowed };
}
