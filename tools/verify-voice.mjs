import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isOggOpus, MAX_VOICE_CLIP_BYTES, MAX_VOICE_INDEX_BYTES, parseVoiceIndex, VOICE_INDEX_REF } from '../src/voice-index.ts';
import { fail, namedMeta, requireFile } from './site-files.mjs';

export function readVoiceIndex({ root, index, allowed }, required) {
  const metas = namedMeta(index, 'keycraft-voice-index');
  if (!metas.length) {
    if (required) fail('Missing required voice index');
    return undefined;
  }
  if (metas.length !== 1 || !VOICE_INDEX_REF.test(metas[0].content ?? '')) {
    fail('Invalid keycraft-voice-index reference');
  }
  const name = metas[0].content.slice(2);
  const bytes = readFileSync(requireFile(root, name, 'voice index'));
  if (bytes.byteLength > MAX_VOICE_INDEX_BYTES) fail('Voice index exceeds the size limit');
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (name !== `assets/voice-index.${digest}.json`) fail('Voice index filename does not match its content');
  const { clips } = parseVoiceIndex(JSON.parse(bytes.toString('utf8')));
  if (!clips.length) fail('Voice index must contain recordings');
  allowed.add(name);
  return { name, clips };
}

// The checked revision can verify coverage against its own prompts. The
// publisher only inspects static files and never imports the PR's catalog code.
export function verifyVoiceFiles({ root, allFiles, allowed }, voice, voiceCatalog) {
  const verified = new Set();
  if (voice) {
    const missing = voiceCatalog && new Set(voiceCatalog());
    for (const [text, digest, expectedBytes] of voice.clips) {
      if (missing && !missing.delete(text)) fail(`Voice catalog has unexpected prompt: ${text}`);
      const name = `voice/${digest}.opus`;
      if (verified.has(name)) continue;
      const bytes = readFileSync(requireFile(root, name, `voice clip for ${JSON.stringify(text)}`));
      if (bytes.byteLength !== expectedBytes || bytes.byteLength > MAX_VOICE_CLIP_BYTES) {
        fail(`Wrong voice clip length: ${name}`);
      }
      if (createHash('sha256').update(bytes).digest('hex') !== digest) fail(`Wrong voice clip digest: ${name}`);
      if (!isOggOpus(bytes)) fail(`Voice clip is not Ogg Opus: ${name}`);
      verified.add(name);
      allowed.add(name);
    }
    if (missing?.size) fail(`Voice catalog is missing prompt: ${missing.values().next().value}`);
  }
  for (const name of allFiles) {
    if ((name === 'voice' || name.startsWith('voice/')) && !verified.has(name)) {
      fail(`Unindexed or stale voice file: ${name}`);
    }
    if (/(?:^|\/)voice-index\.[0-9a-f]{64}\.json$/i.test(name) && name !== voice?.name) {
      fail(`Unreferenced voice index: ${name}`);
    }
  }
  return verified;
}
