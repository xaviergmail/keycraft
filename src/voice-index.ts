export const VOICE_INDEX_REF = /^\.\/assets\/voice-index\.[0-9a-f]{64}\.json$/;
export const VOICE_CLIP_TYPE = 'audio/ogg; codecs=opus';

// Callers enforce these raw-byte bounds before parsing network or release
// files. The parser applies the clip bound to each declared row as well.
export const MAX_VOICE_INDEX_BYTES = 2 * 1024 * 1024;
export const MAX_VOICE_CLIP_BYTES = 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/;
const MAX_CATALOG_TEXT_BYTES = 64 * 1024;

export type VoiceClip = [text: string, sha256: string, bytes: number];

export interface VoiceIndex {
  schema: 1;
  profile: string;
  attribution: string;
  totalBytes: number;
  clips: VoiceClip[];
}

function fail(message: string): never {
  throw new Error(`Invalid voice index: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function plainText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${field} must be nonempty text`);
  if ([...value].some(character => {
    const code = character.codePointAt(0)!;
    return code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
  })) fail(`${field} contains a control character`);
  if (/[<>]/.test(value)) fail(`${field} must be plain text`);
  if (new TextEncoder().encode(value).byteLength > MAX_CATALOG_TEXT_BYTES) fail(`${field} is too long`);
  return value;
}

export function parseVoiceIndex(value: unknown): VoiceIndex {
  if (!isRecord(value)) fail('top level must be an object');
  const fields = new Set(['schema', 'profile', 'attribution', 'totalBytes', 'clips']);
  for (const key of Object.keys(value)) if (!fields.has(key)) fail(`unexpected field: ${key}`);
  if (value.schema !== 1) fail('schema must be 1');
  if (typeof value.profile !== 'string' || !SHA256.test(value.profile)) fail('profile must be a lowercase SHA-256 digest');
  const attribution = plainText(value.attribution, 'attribution');
  if (typeof value.totalBytes !== 'number' || !Number.isSafeInteger(value.totalBytes) || value.totalBytes < 0) {
    fail('totalBytes must be a nonnegative safe integer');
  }
  if (!Array.isArray(value.clips)) fail('clips must be an array');

  const clips: VoiceClip[] = [];
  const texts = new Set<string>();
  const digestBytes = new Map<string, number>();
  let total = 0;
  for (const [index, row] of value.clips.entries()) {
    if (!Array.isArray(row) || row.length !== 3) fail(`clips[${index}] must be a three-item tuple`);
    const text = plainText(row[0], `clips[${index}][0]`);
    const sha256 = row[1];
    const bytes = row[2];
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) fail(`clips[${index}][1] must be a lowercase SHA-256 digest`);
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_VOICE_CLIP_BYTES) {
      fail(`clips[${index}][2] must be a positive byte count within the size limit`);
    }
    const previousBytes = digestBytes.get(sha256);
    if (previousBytes !== undefined && previousBytes !== bytes) {
      fail(`conflicting byte counts for clip digest at clips[${index}]`);
    }
    if (texts.has(text)) fail(`duplicate prompt text at clips[${index}]`);
    texts.add(text);
    digestBytes.set(sha256, bytes);
    total += bytes;
    if (!Number.isSafeInteger(total)) fail('clip byte total exceeds the safe integer range');
    clips.push([text, sha256, bytes]);
  }
  if (total !== value.totalBytes) fail('totalBytes does not equal the clip byte total');
  return { schema: 1, profile: value.profile, attribution, totalBytes: value.totalBytes, clips };
}

function asciiPrefix(bytes: Uint8Array, text: string): boolean {
  if (bytes.byteLength < text.length) return false;
  for (let index = 0; index < text.length; index += 1) if (bytes[index] !== text.charCodeAt(index)) return false;
  return true;
}

export function isOggOpus(bytes: Uint8Array): boolean {
  let offset = 0;
  let packetLength = 0;
  let prefixLength = 0;
  const prefix = new Uint8Array(8);
  let head = false;
  let tags = false;
  let audio = false;
  let eos = false;
  while (offset < bytes.byteLength) {
    if (offset + 27 > bytes.byteLength ||
        bytes[offset] !== 0x4f || bytes[offset + 1] !== 0x67 ||
        bytes[offset + 2] !== 0x67 || bytes[offset + 3] !== 0x53 ||
        bytes[offset + 4] !== 0) return false;
    const segments = bytes[offset + 26];
    const tableStart = offset + 27;
    const bodyStart = tableStart + segments;
    if (bodyStart > bytes.byteLength) return false;
    let bodyLength = 0;
    for (let index = 0; index < segments; index += 1) bodyLength += bytes[tableStart + index];
    const bodyEnd = bodyStart + bodyLength;
    if (bodyEnd > bytes.byteLength) return false;
    if (bytes[offset + 5] & 4) eos = true;
    let cursor = bodyStart;
    for (let index = 0; index < segments; index += 1) {
      const length = bytes[tableStart + index];
      if (prefixLength < prefix.byteLength) {
        const copy = Math.min(length, prefix.byteLength - prefixLength);
        for (let byte = 0; byte < copy; byte += 1) prefix[prefixLength + byte] = bytes[cursor + byte];
        prefixLength += copy;
      }
      packetLength += length;
      cursor += length;
      if (length < 255) {
        const isHead = prefixLength === 8 && asciiPrefix(prefix, 'OpusHead');
        const isTags = prefixLength === 8 && asciiPrefix(prefix, 'OpusTags');
        if (isHead && packetLength >= 19) head = true;
        else if (isTags && packetLength >= 8) tags = true;
        else if (head && tags && packetLength > 0) audio = true;
        packetLength = 0;
        prefixLength = 0;
      }
    }
    offset = bodyEnd;
  }
  return head && tags && audio && eos;
}
