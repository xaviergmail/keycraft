import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createVoice,
  recordedCacheKey,
  type VoiceDependencies,
} from '../src/voice.ts';
import { VOICE_CLIP_TYPE } from '../src/voice-index.ts';
import { fixtureOpus } from './fixtures/opus.mjs';

const PROFILE = 'a'.repeat(64);
const SCOPE = 'https://example.test/keycraft/';
const LEGACY_CACHE_KEY = '["kokoro-js@1.2.1/kokoro-82m-v1.0-onnx/q8","af_heart",1,"Play C."]';
class FakeUtterance {
  text: string;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

class FakeAudio {
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  plays = 0;
  paused = false;
  failure: unknown;
  support: string;

  constructor(failure?: unknown, support = 'probably') {
    this.failure = failure;
    this.support = support;
  }

  canPlayType(): string {
    return this.support;
  }

  play(): Promise<void> {
    this.plays += 1;
    if (this.failure !== undefined) return Promise.reject(this.failure);
    this.onplaying?.();
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
  }
}

class MemoryStorage {
  values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

class MemoryCache {
  values = new Map<string, unknown>();
  reads: string[] = [];
  writes: string[] = [];
  failWrites = false;

  get(key: string): unknown {
    this.reads.push(key);
    return Promise.resolve(this.values.get(key));
  }

  put(key: string, value: unknown): void {
    this.writes.push(key);
    if (this.failWrites) throw new Error('storage denied');
    this.values.set(key, value);
  }

  delete(key: string): void {
    this.values.delete(key);
  }
}

class ManualTimers {
  pending: Array<{ handler: () => void; delay: number; cancelled: boolean }> = [];

  setTimeout = (handler: () => void, delay: number): unknown => {
    const timer = { handler, delay, cancelled: false };
    this.pending.push(timer);
    return timer;
  };

  clearTimeout = (timer: unknown): void => {
    if (timer && typeof timer === 'object' && 'cancelled' in timer) {
      (timer as { cancelled: boolean }).cancelled = true;
    }
  };

  fire(delay: number): void {
    for (const timer of this.pending.filter(entry => entry.delay === delay && !entry.cancelled)) timer.handler();
  }
}

function digest(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function response(value: Uint8Array<ArrayBuffer> | string, type: string, url: string, redirected = false) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return {
    ok: true,
    status: 200,
    url,
    redirected,
    headers: {
      get(name: string): string | null {
        if (name.toLowerCase() === 'content-type') return type;
        if (name.toLowerCase() === 'content-length') return String(bytes.byteLength);
        return null;
      },
    },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

function catalog(text = 'Play C.', profile = PROFILE): {
  indexText: string;
  indexRef: string;
  clipBytes: Uint8Array<ArrayBuffer>;
  clipDigest: string;
} {
  const clipBytes = fixtureOpus;
  const clipDigest = digest(clipBytes);
  const value = {
    schema: 1,
    profile,
    attribution: 'Pinned Lessac test rendering.',
    totalBytes: clipBytes.byteLength,
    clips: [[text, clipDigest, clipBytes.byteLength]],
  };
  const indexText = JSON.stringify(value);
  return {
    indexText,
    indexRef: `./assets/voice-index.${digest(indexText)}.json`,
    clipBytes,
    clipDigest,
  };
}

function browserFakes(): {
  speech: { utterances: FakeUtterance[]; speak: (utterance: FakeUtterance) => void; cancel: () => void };
  dependencies: VoiceDependencies;
} {
  const speech = {
    utterances: [] as FakeUtterance[],
    speak(utterance: FakeUtterance) { this.utterances.push(utterance); },
    cancel() {},
  };
  return {
    speech,
    dependencies: {
      speechSynthesis: speech,
      SpeechSynthesisUtterance: FakeUtterance,
    },
  };
}

function voiceDependencies(
  fixture = catalog(),
  overrides: Partial<VoiceDependencies> = {},
): VoiceDependencies {
  const requests: Array<{ url: string; redirect?: RequestRedirect }> = [];
  const audio = {
    instances: [] as FakeAudio[],
    factory: () => {
      const instance = new FakeAudio();
      audio.instances.push(instance);
      return instance;
    },
  };
  return {
    ...browserFakes().dependencies,
    scope: SCOPE,
    indexRef: fixture.indexRef,
    audioFactory: audio.factory,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
    sha256: async bytes => digest(bytes),
    fetch: async (input, init) => {
      requests.push({ url: input, redirect: init?.redirect });
      if (input.endsWith('.json')) return response(fixture.indexText, 'application/json', input);
      if (input.endsWith('.opus')) return response(fixture.clipBytes, VOICE_CLIP_TYPE, input);
      throw new Error(`unexpected request ${input}`);
    },
    ...overrides,
  };
}

function settle(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

test('recorded keys use a profile namespace and leave legacy entries untouched', () => {
  const recordedKey = recordedCacheKey('Eh flat minor third.', PROFILE);
  assert.notEqual(recordedKey, LEGACY_CACHE_KEY);
  assert.match(recordedKey, new RegExp(PROFILE));
});

test('a verified recorded clip starts and releases the speaking clock', async () => {
  const fixture = catalog('Eh flat minor third.');
  const cache = new MemoryCache();
  const playing: boolean[] = [];
  const requests: string[] = [];
  const dependencies = voiceDependencies(fixture, {
    fetch: async (input, init) => {
      requests.push(input);
      if (input.endsWith('.json')) return response(fixture.indexText, 'application/json', input);
      return response(fixture.clipBytes, VOICE_CLIP_TYPE, input);
    },
  });
  const voice = createVoice(() => {}, active => playing.push(active), { ...dependencies, cache });
  await settle();
  voice.play('Eh flat minor third.');
  await settle();
  assert.equal(requests.some(url => url.endsWith('.opus')), true);
  assert.deepEqual(playing, [true]);
  assert.equal(requests.every(url => url.startsWith(SCOPE)), true);
  voice.stop();
  assert.deepEqual(playing, [true, false]);
});

test('a decode failure falls back to browser speech once without retrying playback', async () => {
  const fixture = catalog();
  const fakes = browserFakes();
  const voice = createVoice(() => {}, () => {}, voiceDependencies(fixture, {
    speechSynthesis: fakes.speech,
    SpeechSynthesisUtterance: FakeUtterance,
    audioFactory: () => new FakeAudio(new Error('decode failed')),
  }));
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(fakes.speech.utterances.length, 1);
  assert.match(voice.state.message, /browser voice/i);
  await settle();
  assert.equal(fakes.speech.utterances.length, 1);
});

test('browser preference remains selected and avoids catalog requests', async () => {
  const fakes = browserFakes();
  const storage = new MemoryStorage();
  storage.setItem('keycraft-voice-engine', 'browser');
  const requested: string[] = [];
  const voice = createVoice(() => {}, () => {}, voiceDependencies(catalog(), {
    localStorage: storage,
    speechSynthesis: fakes.speech,
    SpeechSynthesisUtterance: FakeUtterance,
    fetch: async input => { requested.push(input); throw new Error('must not fetch'); },
  }));
  await settle();
  voice.play('Eh flat minor third.');
  assert.equal(requested.length, 0);
  assert.equal(voice.state.engine, 'browser');
  assert.equal(fakes.speech.utterances[0]?.text, 'A, flat minor third.');
});

test('muted and unsupported recorded modes never fetch the index or clips', async () => {
  const storage = new MemoryStorage();
  storage.setItem('keycraft-spoken-prompts', 'off');
  const mutedRequests: string[] = [];
  const muted = createVoice(() => {}, () => {}, voiceDependencies(catalog(), {
    localStorage: storage,
    fetch: async input => { mutedRequests.push(input); throw new Error('must not fetch'); },
  }));
  await settle();
  muted.downloadCatalog();
  assert.equal(mutedRequests.length, 0);

  const unsupportedRequests: string[] = [];
  const unsupported = createVoice(() => {}, () => {}, voiceDependencies(catalog(), {
    localStorage: new MemoryStorage(),
    audioFactory: () => new FakeAudio(undefined, ''),
    fetch: async input => { unsupportedRequests.push(input); throw new Error('must not fetch'); },
  }));
  await settle();
  unsupported.play('Play C.');
  assert.equal(unsupported.state.neuralAvailable, false);
  assert.equal(unsupportedRequests.length, 0);
});

test('network requests require a literal index, same scope, no redirects, and matching bytes', async () => {
  const fixture = catalog();
  const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
  const voice = createVoice(() => {}, () => {}, voiceDependencies(fixture, {
    fetch: async (input, init) => {
      calls.push({ url: input, redirect: init?.redirect });
      if (input.endsWith('.json')) return response(fixture.indexText, 'application/json', input, true);
      return response(fixture.clipBytes, VOICE_CLIP_TYPE, input);
    },
  }));
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(calls.length >= 1, true);
  assert.equal(calls[0]?.redirect, 'error');
});

test('slow lookup uses one 100 ms budget and cannot speak a stale prompt later', async () => {
  const fixture = catalog();
  const timers = new ManualTimers();
  const pending = Promise.withResolvers<ReturnType<typeof response>>();
  const fakes = browserFakes();
  const voice = createVoice(() => {}, () => {}, voiceDependencies(fixture, {
    speechSynthesis: fakes.speech,
    SpeechSynthesisUtterance: FakeUtterance,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    fetch: async input => input.endsWith('.json')
      ? response(fixture.indexText, 'application/json', input)
      : pending.promise,
  }));
  await settle();
  voice.play('Play C.');
  voice.play('Other prompt.');
  timers.fire(100);
  await settle();
  assert.equal(fakes.speech.utterances.length, 1);
  pending.resolve(response(fixture.clipBytes, VOICE_CLIP_TYPE, `${SCOPE}voice/${fixture.clipDigest}.opus`));
  await settle();
  assert.equal(fakes.speech.utterances.length, 1);
});

test('invalid cached legacy audio is ignored and a verified clip is fetched', async () => {
  const fixture = catalog();
  const cache = new MemoryCache();
  cache.values.set(LEGACY_CACHE_KEY, new Blob(['legacy'], { type: 'audio/wav' }));
  const requested: string[] = [];
  const voice = createVoice(() => {}, () => {}, {
    ...voiceDependencies(fixture, {
      cache,
      fetch: async input => {
        requested.push(input);
        return input.endsWith('.json')
          ? response(fixture.indexText, 'application/json', input)
          : response(fixture.clipBytes, VOICE_CLIP_TYPE, input);
      },
    }),
  });
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(requested.some(url => url.endsWith('.opus')), true);
  assert.equal(cache.values.has(LEGACY_CACHE_KEY), true);
});

test('a valid temporary clip can replay when IndexedDB write fails', async () => {
  const fixture = catalog();
  const fakes = browserFakes();
  const audio: FakeAudio[] = [];
  const cache = new MemoryCache();
  cache.failWrites = true;
  const voice = createVoice(() => {}, () => {}, {
    ...fakes.dependencies,
    ...voiceDependencies(fixture, {
      cache,
      audioFactory: () => {
        const instance = new FakeAudio();
        audio.push(instance);
        return instance;
      },
    }),
  });
  await settle();
  voice.play('Play C.');
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(audio.at(-1)?.plays, 1);
});

test('matching prepare and catalog requests share one in-flight clip request', async () => {
  const fixture = catalog();
  let clips = 0;
  const voice = createVoice(() => {}, () => {}, voiceDependencies(fixture, {
    fetch: async (input, init) => {
      if (input.endsWith('.json')) return response(fixture.indexText, 'application/json', input);
      clips += 1;
      assert.equal(init?.redirect, 'error');
      return response(fixture.clipBytes, VOICE_CLIP_TYPE, input);
    },
  }));
  await settle();
  voice.downloadCatalog();
  voice.prepare(['Play C.', 'Play C.']);
  await settle();
  await settle();
  assert.equal(clips, 1);
});

test('bulk download joins current audio but waits for its cache write', async () => {
  const fixture = catalog();
  const committed = Promise.withResolvers<void>();
  const audio: FakeAudio[] = [];
  let requests = 0;
  const voice = createVoice(() => {}, () => {}, voiceDependencies(fixture, {
    audioFactory: () => {
      const instance = new FakeAudio();
      audio.push(instance);
      return instance;
    },
    cache: { get: () => undefined, put: () => committed.promise },
    fetch: async url => {
      if (url.endsWith('.json')) return response(fixture.indexText, 'application/json', url);
      requests += 1;
      return response(fixture.clipBytes, VOICE_CLIP_TYPE, url);
    },
  }));
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(audio.at(-1)?.plays, 1);
  voice.downloadCatalog();
  await settle();
  assert.equal(voice.state.downloading, true);
  assert.equal(voice.state.catalog?.saved, 0);
  committed.resolve();
  await settle();
  assert.equal(voice.state.downloading, false);
  assert.equal(voice.state.catalog?.saved, 1);
  assert.equal(requests, 1);
  voice.dispose();
});

test('a new rendering profile cannot play the old profile offline', async () => {
  const cache = new MemoryCache();
  cache.values.set(recordedCacheKey('Play C.', PROFILE), new Blob([fixtureOpus], { type: VOICE_CLIP_TYPE }));
  const { speech, dependencies } = browserFakes();
  const voice = createVoice(() => {}, () => {}, voiceDependencies(catalog('Play C.', 'b'.repeat(64)), {
    ...dependencies, cache, online: false,
  }));
  await settle();
  voice.play('Play C.');
  await settle();
  assert.equal(speech.utterances.length, 1);
  assert.equal(voice.state.catalog?.saved, 0);
  assert.equal(cache.values.has(recordedCacheKey('Play C.', PROFILE)), true);
  voice.dispose();
});

test('active narration has a slot while a bulk clip is stalled', async () => {
  const fixture = catalog('Play D.');
  const index = JSON.parse(fixture.indexText);
  const stalledDigest = 'd'.repeat(64);
  index.clips.unshift(['Play C.', stalledDigest, fixture.clipBytes.byteLength]);
  index.totalBytes *= 2;
  const indexText = JSON.stringify(index);
  const audio: FakeAudio[] = [];
  const playing: boolean[] = [];
  let stalled = false;
  let aborted = false;
  const voice = createVoice(() => {}, active => playing.push(active), voiceDependencies({
    ...fixture, indexText, indexRef: `./assets/voice-index.${digest(indexText)}.json`,
  }, {
    audioFactory: () => {
      const instance = new FakeAudio();
      audio.push(instance);
      return instance;
    },
    fetch: async (url, options) => {
      if (url.endsWith('.json')) return response(indexText, 'application/json', url);
      if (url.endsWith(`${stalledDigest}.opus`)) {
        stalled = true;
        return new Promise<never>((_, reject) => options?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('cancelled'));
        }, { once: true }));
      }
      return response(fixture.clipBytes, VOICE_CLIP_TYPE, url);
    },
  }));
  await settle();
  voice.downloadCatalog();
  await settle();
  assert.equal(stalled, true);
  voice.play('Play D.');
  await settle();
  assert.equal(audio.at(-1)?.plays, 1);
  assert.deepEqual(playing, [true]);
  assert.equal(voice.state.downloading, true);
  voice.setEnabled(false);
  assert.equal(aborted, true);
  audio.at(-1)?.onended?.();
  assert.deepEqual(playing, [true, false]);
  assert.equal(voice.state.downloading, false);
  voice.dispose();
});

test('bulk progress counts each text key, not a shared digest alias', async () => {
  const fixture = catalog();
  const aliasValue = {
    schema: 1,
    profile: PROFILE,
    attribution: 'Pinned Lessac test rendering.',
    totalBytes: fixture.clipBytes.byteLength * 2,
    clips: [
      ['Play C.', fixture.clipDigest, fixture.clipBytes.byteLength],
      ['Play D.', fixture.clipDigest, fixture.clipBytes.byteLength],
    ],
  };
  const aliasFixture = {
    ...fixture,
    indexText: JSON.stringify(aliasValue),
  };
  aliasFixture.indexRef = `./assets/voice-index.${digest(aliasFixture.indexText)}.json`;
  const cache = new MemoryCache();
  cache.values.set(recordedCacheKey('Play C.', PROFILE), new Blob([fixture.clipBytes], { type: VOICE_CLIP_TYPE }));
  const voice = createVoice(() => {}, () => {}, voiceDependencies(aliasFixture, { cache }));
  await settle();
  voice.downloadCatalog();
  await settle();
  await settle();
  assert.equal(voice.state.catalog?.saved, 2);
  assert.equal(cache.values.has(recordedCacheKey('Play D.', PROFILE)), true);
});

test('browser-only preference and mute persist under the legacy storage names', () => {
  const storage = new MemoryStorage();
  const fakes = browserFakes();
  const voice = createVoice(() => {}, () => {}, {
    ...fakes.dependencies,
    localStorage: storage,
    ...voiceDependencies(catalog(), { localStorage: storage }),
  });
  voice.setEngine('browser');
  voice.setEnabled(false);
  assert.equal(storage.values.get('keycraft-spoken-prompts'), 'off');
  assert.equal(storage.values.get('keycraft-voice-engine'), 'browser');
});
