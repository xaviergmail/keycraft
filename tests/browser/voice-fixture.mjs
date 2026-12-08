import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { voiceCatalog } from '../../src/prompts.ts';
import { fixtureOpus } from '../fixtures/opus.mjs';

const opusDigest = bytes => createHash('sha256').update(bytes).digest('hex');
export const opusName = bytes => `voice/${opusDigest(bytes)}.opus`;

export async function stageVoice(dir, bytes = fixtureOpus, profile = 'a'.repeat(64)) {
  const digest = opusDigest(bytes);
  const clips = [...voiceCatalog()].map(text => [text, digest, bytes.length]);
  await mkdir(dir);
  await Promise.all([
    writeFile(join(dir, `${digest}.opus`), bytes),
    writeFile(join(dir, 'index.json'), JSON.stringify({
      schema: 1, profile, attribution: 'Synthetic Opus QA fixture',
      totalBytes: clips.length * bytes.length, clips,
    })),
  ]);
  return dir;
}
