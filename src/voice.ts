import {
  isOggOpus,
  MAX_VOICE_CLIP_BYTES,
  MAX_VOICE_INDEX_BYTES,
  VOICE_CLIP_TYPE,
  VOICE_INDEX_REF,
  parseVoiceIndex,
  type VoiceIndex,
} from './voice-index.ts';

export type VoiceEngine = 'neural' | 'browser';

export interface VoiceState {
  enabled: boolean;
  engine: VoiceEngine;
  neuralAvailable: boolean;
  browserAvailable: boolean;
  message: string;
  downloading: boolean;
  catalog?: {
    saved: number;
    total: number;
    bytesSaved: number;
    totalBytes: number;
    attribution: string;
  };
}

interface AudioLike {
  paused?: boolean;
  onplaying?: (() => void) | null;
  onended?: (() => void) | null;
  onerror?: ((event?: unknown) => void) | null;
  canPlayType?: (type: string) => string;
  play: () => void | Promise<void>;
  pause?: () => void;
}

interface SpeechUtteranceLike {
  text: string;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

interface SpeechSynthesisLike {
  speak: (utterance: SpeechUtteranceLike) => void;
  cancel: () => void;
}

interface CacheLike {
  get: (key: string) => unknown;
  put: (key: string, value: unknown) => unknown;
  delete?: (key: string) => unknown;
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

interface DocumentLike {
  baseURI?: string;
  querySelector?: (selector: string) => { content?: string | null } | null;
}

interface ResponseLike {
  ok?: boolean;
  status?: number;
  redirected?: boolean;
  url?: string;
  headers?: { get: (name: string) => string | null };
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

type FetchLike = (input: string, init?: {
  redirect?: RequestRedirect;
  credentials?: RequestCredentials;
  signal?: AbortSignal;
}) => Promise<ResponseLike>;

interface ClipMetadata {
  digest: string;
  bytes: number;
  key: string;
}

interface QueueJob {
  key: string;
  clip: ClipMetadata;
  priority: number;
  bulk: boolean;
  resolve: (clip: Blob | undefined) => void;
  ready: Promise<Blob | undefined>;
  finish: () => void;
  done: Promise<void>;
}

interface Playback {
  token: number;
  text: string;
  audio?: AudioLike;
  url?: string;
  started: boolean;
  watchdog?: unknown;
}

export interface VoiceDependencies {
  Audio?: new (url: string) => AudioLike;
  audioFactory?: (url: string) => AudioLike;
  SpeechSynthesisUtterance?: new (text: string) => SpeechUtteranceLike;
  speechSynthesis?: SpeechSynthesisLike;
  URL?: {
    createObjectURL?: (value: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  indexedDB?: IDBFactory;
  cache?: CacheLike;
  localStorage?: StorageLike;
  navigator?: { onLine?: boolean; speechSynthesis?: SpeechSynthesisLike };
  document?: DocumentLike;
  scope?: string;
  indexRef?: string;
  fetch?: FetchLike;
  sha256?: (bytes: Uint8Array) => Promise<string>;
  online?: boolean;
  setTimeout?: (handler: () => void, delay: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  cacheDeadlineMs?: number;
  requestTimeoutMs?: number;
  cacheOperationMs?: number;
}

export interface VoiceController {
  readonly state: VoiceState;
  play(text: string): void;
  stop(): void;
  prepare(texts: Iterable<string>): void;
  downloadCatalog(): void;
  setEnabled(enabled: boolean): void;
  setEngine(engine: VoiceEngine): void;
  dispose(): void;
}

export const VOICE_CACHE_NAME = 'keycraft-prompt-audio';
export const VOICE_CACHE_STORE = 'clips';
export const VOICE_PREFERENCE_KEY = 'keycraft-spoken-prompts';
export const VOICE_ENGINE_KEY = 'keycraft-voice-engine';
export const RECORDED_AUDIO_NAMESPACE = 'keycraft-recorded-opus-v1';

const CACHE_DEADLINE_MS = 100;
const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_OPERATION_MS = 2_000;
const RECENT_CLIP_LIMIT = 8;
const MAX_CONCURRENT_REQUESTS = 2;
const VOICE_AUDIO_TYPE = VOICE_CLIP_TYPE.toLowerCase();

export function recordedCacheKey(text: string, profile: string): string {
  return JSON.stringify([RECORDED_AUDIO_NAMESPACE, profile, text]);
}

function mergeDependencies(dependencies: readonly VoiceDependencies[]): VoiceDependencies {
  const merged: VoiceDependencies = {};
  for (const dependency of dependencies) {
    if (dependency && typeof dependency === 'object') Object.assign(merged, dependency);
  }
  return merged;
}

function browserGlobal(): Record<string, unknown> {
  return typeof globalThis === 'undefined' ? {} : globalThis as unknown as Record<string, unknown>;
}

function getStorage(dependencies: VoiceDependencies): StorageLike | undefined {
  try {
    return dependencies.localStorage ?? (typeof window === 'undefined' ? undefined : window.localStorage);
  } catch {
    return undefined;
  }
}

function getSpeechSynthesis(dependencies: VoiceDependencies): SpeechSynthesisLike | undefined {
  const explicit = dependencies.speechSynthesis;
  if (explicit) return explicit;
  const candidate = browserGlobal().speechSynthesis;
  return candidate && typeof candidate === 'object' ? candidate as SpeechSynthesisLike : undefined;
}

function getUtteranceConstructor(dependencies: VoiceDependencies): (new (text: string) => SpeechUtteranceLike) | undefined {
  const explicit = dependencies.SpeechSynthesisUtterance;
  if (explicit) return explicit;
  const candidate = browserGlobal().SpeechSynthesisUtterance;
  return typeof candidate === 'function' ? candidate as new (text: string) => SpeechUtteranceLike : undefined;
}

function getAudioFactory(dependencies: VoiceDependencies): ((url: string) => AudioLike) | undefined {
  if (dependencies.audioFactory) return dependencies.audioFactory;
  if (dependencies.Audio) return (url: string) => new dependencies.Audio!(url);
  const candidate = browserGlobal().Audio;
  if (typeof candidate !== 'function') return undefined;
  return (url: string) => new (candidate as new (url: string) => AudioLike)(url);
}

function getFetch(dependencies: VoiceDependencies): FetchLike | undefined {
  if (dependencies.fetch) return dependencies.fetch;
  const candidate = browserGlobal().fetch;
  return typeof candidate === 'function' ? candidate.bind(globalThis) as FetchLike : undefined;
}

function normalizeBrowserText(text: string): string {
  return text.replace(/\bEh\b/g, 'A,');
}

function uniqueTexts(texts: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const text of texts) if (text && !seen.has(text)) seen.add(text);
  return [...seen];
}

function isNotAllowed(error: unknown): boolean {
  if (typeof error === 'string') {
    const message = error.toLowerCase();
    return message.includes('notallowed') || message.includes('not allowed');
  }
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: unknown; error?: unknown; message?: unknown };
  const name = String(value.name ?? '').toLowerCase();
  const reason = String(value.error ?? '').toLowerCase();
  const message = String(value.message ?? '').toLowerCase();
  return name === 'notallowederror' || reason === 'not-allowed' || message.includes('not allowed');
}

function clipBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

function opusMime(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized === VOICE_AUDIO_TYPE) return true;
  return normalized.startsWith('audio/ogg;') && /(?:^|[; ])codecs\s*=\s*opus(?:[; ]|$)/.test(normalized);
}

function cachedClip(value: unknown): value is Blob {
  return clipBlob(value) && value.size > 0 && value.size <= MAX_VOICE_CLIP_BYTES && opusMime(value.type);
}

function shaHex(bytes: Uint8Array): string {
  let output = '';
  for (const byte of bytes) output += byte.toString(16).padStart(2, '0');
  return output;
}

function scopeURL(dependencies: VoiceDependencies, documentLike: DocumentLike | undefined): URL | undefined {
  const raw = dependencies.scope ?? documentLike?.baseURI;
  if (!raw) return undefined;
  try {
    const location = browserGlobal().location as { href?: string } | undefined;
    const url = new URL(raw, location?.href);
    return new URL('./', url);
  } catch {
    return undefined;
  }
}

function indexReference(dependencies: VoiceDependencies, documentLike: DocumentLike | undefined): string | undefined {
  const explicit = dependencies.indexRef;
  if (explicit !== undefined) return explicit;
  try {
    return documentLike?.querySelector?.('meta[name="keycraft-voice-index"]')?.content ?? undefined;
  } catch {
    return undefined;
  }
}

function sameScope(request: URL, response: ResponseLike, scope: URL): boolean {
  if (request.origin !== scope.origin || response.redirected === true) return false;
  const scopePath = scope.pathname.endsWith('/') ? scope.pathname : `${scope.pathname}/`;
  if (!request.pathname.startsWith(scopePath)) return false;
  if (response.url) {
    try {
      const actual = new URL(response.url, request.href);
      if (actual.href !== request.href || actual.origin !== scope.origin || !actual.pathname.startsWith(scopePath)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function responseSuccessful(response: ResponseLike): boolean {
  if (response.ok === false) return false;
  return response.status === undefined || (response.status >= 200 && response.status < 300);
}

function responseLength(response: ResponseLike): number | undefined {
  try {
    const value = response.headers?.get('content-length');
    if (!value) return undefined;
    const length = Number(value);
    return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
  } catch {
    return undefined;
  }
}

export function createVoice(
  onStatus: (state: VoiceState) => void,
  onPlaying: (playing: boolean) => void,
  ...injected: readonly VoiceDependencies[]
): VoiceController {
  const dependencies = mergeDependencies(injected);
  const globals = browserGlobal();
  const documentLike = dependencies.document ?? (globals.document as DocumentLike | undefined);
  const speechSynthesis = getSpeechSynthesis(dependencies);
  const utteranceConstructor = getUtteranceConstructor(dependencies);
  const audioFactory = getAudioFactory(dependencies);
  const fetchLike = getFetch(dependencies);
  const cacheAdapter = dependencies.cache;
  const indexedDatabase = dependencies.indexedDB ?? (globals.indexedDB as IDBFactory | undefined);
  const storage = getStorage(dependencies);
  const navigatorLike = dependencies.navigator ??
    (globals.navigator as { onLine?: boolean; speechSynthesis?: SpeechSynthesisLike } | undefined);
  const urlApi = dependencies.URL ?? globals.URL as { createObjectURL?: (value: Blob) => string; revokeObjectURL?: (url: string) => void } | undefined;
  const scope = scopeURL(dependencies, documentLike);
  const literalIndexRef = indexReference(dependencies, documentLike);
  const catalogAvailable = Boolean(fetchLike && scope && literalIndexRef && VOICE_INDEX_REF.test(literalIndexRef));
  const browserAvailable = Boolean(speechSynthesis && utteranceConstructor);
  let recordedAvailable = false;
  if (audioFactory && catalogAvailable) {
    try {
      const probe = audioFactory('');
      const support = probe.canPlayType?.(VOICE_CLIP_TYPE)?.toLowerCase().trim();
      recordedAvailable = support === 'probably' || support === 'maybe';
    } catch {
      recordedAvailable = false;
    }
  }
  const neuralAvailable = recordedAvailable;
  const deadlineMs = dependencies.cacheDeadlineMs ?? CACHE_DEADLINE_MS;
  const requestTimeoutMs = dependencies.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const cacheOperationMs = dependencies.cacheOperationMs ?? CACHE_OPERATION_MS;
  const schedule = dependencies.setTimeout ?? ((handler: () => void, delay: number) => globalThis.setTimeout(handler, delay));
  const cancelSchedule = dependencies.clearTimeout ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const online = (): boolean => dependencies.online ?? navigatorLike?.onLine !== false;

  let enabledPreference = true;
  let savedEngine: VoiceEngine | undefined;
  try {
    enabledPreference = storage?.getItem(VOICE_PREFERENCE_KEY) !== 'off';
    const value = storage?.getItem(VOICE_ENGINE_KEY);
    if (value === 'neural' || value === 'browser') savedEngine = value;
  } catch {
    enabledPreference = true;
  }
  const initialEngine: VoiceEngine = savedEngine ?? (neuralAvailable ? 'neural' : 'browser');
  const state: VoiceState = {
    enabled: enabledPreference && (neuralAvailable || browserAvailable),
    engine: initialEngine,
    neuralAvailable,
    browserAvailable,
    downloading: false,
    message: !enabledPreference ? 'Spoken prompts off.' :
      initialEngine === 'browser' && !browserAvailable ? 'Browser voice is unavailable. Follow the written prompt.' :
      initialEngine === 'neural' && !neuralAvailable ? 'Recorded voice is unavailable in this browser.' :
      initialEngine === 'browser' ? 'Using browser voice.' : 'Using recorded voice.',
  };

  let generation = 0;
  let disposed = false;
  let index: Map<string, ClipMetadata> | undefined;
  let indexPromise: Promise<VoiceIndex | undefined> | undefined;
  let activePlayback: Playback | undefined;
  let downloadGeneration = 0;
  let databasePromise: Promise<IDBDatabase | undefined> | undefined;
  const recentClips = new Map<string, Blob>();
  const queue: QueueJob[] = [];
  const pendingJobs = new Map<string, QueueJob>();
  const activeJobs = new Set<QueueJob>();
  const activeControllers = new Set<AbortController>();
  let activeBulk = 0;
  const fallbackTokens = new Set<number>();
  const savedKeys = new Map<string, number>();

  const emitState = (patch?: Partial<VoiceState>): void => {
    if (patch) Object.assign(state, patch);
    onStatus({
      ...state,
      catalog: state.catalog ? { ...state.catalog } : undefined,
    });
  };

  const setMessage = (message: string): void => emitState({ message });
  const isCurrent = (token: number): boolean => !disposed && token === generation;
  const recordedMode = (): boolean => state.enabled && state.engine === 'neural' && recordedAvailable && !disposed;

  const rememberClip = (key: string, clip: Blob): void => {
    recentClips.delete(key);
    recentClips.set(key, clip);
    while (recentClips.size > RECENT_CLIP_LIMIT) recentClips.delete(recentClips.keys().next().value!);
  };

  const markSaved = (clip: ClipMetadata): void => {
    const catalog = state.catalog;
    if (disposed || !catalog || savedKeys.has(clip.key)) return;
    savedKeys.set(clip.key, clip.bytes);
    catalog.saved += 1;
    catalog.bytesSaved += clip.bytes;
    emitState();
  };

  const unmarkSaved = (key: string): void => {
    const catalog = state.catalog;
    const size = savedKeys.get(key);
    if (!catalog || size === undefined) return;
    savedKeys.delete(key);
    catalog.saved -= 1;
    catalog.bytesSaved -= size;
    emitState();
  };

  const releasePlayback = (playback: Playback): void => {
    if (playback.watchdog !== undefined) cancelSchedule(playback.watchdog);
    playback.watchdog = undefined;
    if (playback.started) {
      playback.started = false;
      onPlaying(false);
    }
  };

  const revokePlayback = (playback: Playback): void => {
    releasePlayback(playback);
    playback.audio?.pause?.();
    if (playback.url) urlApi?.revokeObjectURL?.(playback.url);
  };

  const finishPlayback = (token: number, message?: string, expected?: Playback): void => {
    const playback = activePlayback;
    if (!playback || playback.token !== token || (expected !== undefined && playback !== expected)) return;
    revokePlayback(playback);
    activePlayback = undefined;
    if (message !== undefined) setMessage(message);
  };

  const beginPlayback = (token: number, expected: Playback): void => {
    const playback = activePlayback;
    if (!playback || playback !== expected || playback.token !== token || playback.started || !isCurrent(token)) return;
    playback.started = true;
    onPlaying(true);
    if (!isCurrent(token) || activePlayback !== playback) return;
    const timeout = Math.max(12_000, playback.text.length * 120);
    playback.watchdog = schedule(() => {
      if (isCurrent(token)) {
        speechSynthesis?.cancel();
        finishPlayback(token, 'Voice playback timed out. Replay to try again.', playback);
      }
    }, timeout);
  };

  const speakBrowser = (text: string, token: number): void => {
    if (!isCurrent(token) || !browserAvailable || !speechSynthesis || !utteranceConstructor) return;
    const playback: Playback = { token, text, started: false };
    activePlayback = playback;
    try {
      const utterance = new utteranceConstructor(normalizeBrowserText(text));
      utterance.lang = 'en-US';
      utterance.onstart = () => beginPlayback(token, playback);
      utterance.onend = () => finishPlayback(token, undefined, playback);
      utterance.onerror = (event?: unknown) => {
        const message = isNotAllowed(event) ? 'Select Replay prompt to allow audio playback.' : 'Browser voice could not play. Replay to try again.';
        finishPlayback(token, message, playback);
      };
      speechSynthesis.speak(utterance);
    } catch (error) {
      const message = isNotAllowed(error) ? 'Select Replay prompt to allow audio playback.' : 'Browser voice could not start. Replay to try again.';
      finishPlayback(token, message, playback);
    }
  };

  const playAudio = (clip: Blob, text: string, token: number, key: string): void => {
    let url: string | undefined;
    let playback: Playback | undefined;
    const fail = (error: unknown): void => {
      if (!isCurrent(token) || (playback && activePlayback !== playback)) return;
      if (playback && activePlayback === playback) finishPlayback(token, undefined, playback);
      else if (url) urlApi?.revokeObjectURL?.(url);
      if (isNotAllowed(error)) {
        setMessage('Select Replay prompt to allow audio playback.');
        return;
      }
      recentClips.delete(key);
      unmarkSaved(key);
      void cacheDelete(key);
      fallbackAfterRecordedFailure(text, token);
    };
    try {
      if (!audioFactory || !urlApi?.createObjectURL) throw new Error('Recorded audio playback is unavailable');
      url = urlApi.createObjectURL(clip);
      const audio = audioFactory(url);
      playback = { token, text, audio, url, started: false };
      activePlayback = playback;
      audio.onplaying = () => beginPlayback(token, playback!);
      audio.onended = () => finishPlayback(token, 'Recorded voice ready.', playback);
      audio.onerror = fail;
      void Promise.resolve(audio.play()).catch(fail);
    } catch (error) {
      fail(error);
    }
  };

  const openDatabase = (): Promise<IDBDatabase | undefined> => {
    if (cacheAdapter || !indexedDatabase) return Promise.resolve(undefined);
    if (!databasePromise) {
      databasePromise = new Promise((resolve) => {
        let request: IDBOpenDBRequest;
        try {
          request = indexedDatabase.open(VOICE_CACHE_NAME, 1);
        } catch {
          resolve(undefined);
          return;
        }
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(VOICE_CACHE_STORE)) database.createObjectStore(VOICE_CACHE_STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(undefined);
        request.onblocked = () => resolve(undefined);
      });
    }
    return databasePromise;
  };

  const cacheGet = async (key: string): Promise<unknown> => {
    if (cacheAdapter) {
      try {
        return await cacheAdapter.get(key);
      } catch {
        return undefined;
      }
    }
    const database = await openDatabase();
    if (!database) return undefined;
    try {
      return await new Promise<unknown>((resolve) => {
        const transaction = database.transaction(VOICE_CACHE_STORE, 'readonly');
        const request = transaction.objectStore(VOICE_CACHE_STORE).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(undefined);
      });
    } catch {
      return undefined;
    }
  };

  const cachePut = async (key: string, value: Blob): Promise<boolean> => {
    try {
      if (cacheAdapter) {
        await cacheAdapter.put(key, value);
        return true;
      }
      const database = await openDatabase();
      if (!database) return false;
      return await new Promise<boolean>((resolve) => {
        const transaction = database.transaction(VOICE_CACHE_STORE, 'readwrite');
        transaction.objectStore(VOICE_CACHE_STORE).put(value, key);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => resolve(false);
        transaction.onabort = () => resolve(false);
      });
    } catch {
      return false;
    }
  };

  const cacheDelete = async (key: string): Promise<void> => {
    if (cacheAdapter?.delete) {
      try { await cacheAdapter.delete(key); } catch { /* optional */ }
      return;
    }
    const database = await openDatabase();
    if (!database) return;
    try {
      await new Promise<void>((resolve) => {
        const transaction = database.transaction(VOICE_CACHE_STORE, 'readwrite');
        transaction.objectStore(VOICE_CACHE_STORE).delete(key);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      });
    } catch {
      // Storage is optional.
    }
  };

  const withTimeout = async <T>(operation: Promise<T>, timeoutMs: number): Promise<T | undefined> => {
    let timer: unknown;
    const timeout = new Promise<undefined>((resolve) => {
      timer = schedule(() => resolve(undefined), Math.max(0, timeoutMs));
    });
    try {
      return await Promise.race([operation, timeout]);
    } finally {
      if (timer !== undefined) cancelSchedule(timer);
    }
  };

  const digestBytes = async (bytes: Uint8Array<ArrayBuffer>): Promise<string | undefined> => {
    if (dependencies.sha256) {
      try {
        const value = await dependencies.sha256(bytes);
        return value.toLowerCase();
      } catch {
        return undefined;
      }
    }
    try {
      const cryptoLike = globals.crypto as Crypto | undefined;
      if (!cryptoLike?.subtle) return undefined;
      const hash = await cryptoLike.subtle.digest('SHA-256', bytes);
      return shaHex(new Uint8Array(hash));
    } catch {
      return undefined;
    }
  };

  const abortRequests = (): void => {
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
  };

  const readBody = async (response: ResponseLike, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const length = responseLength(response);
    if (length !== undefined && length > limit) return undefined;
    if (!response.body) {
      const buffer = await response.arrayBuffer?.();
      return buffer && buffer.byteLength <= limit ? new Uint8Array(buffer) : undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > limit) return undefined;
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  };

  const fetchBytes = async (request: URL, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    if (!fetchLike || !scope || !sameScope(request, { url: request.href }, scope)) return undefined;
    const controller = new AbortController();
    activeControllers.add(controller);
    const read = async () => {
      const response = await fetchLike(request.href, {
        redirect: 'error', credentials: 'same-origin', signal: controller.signal,
      });
      if (!responseSuccessful(response) || !sameScope(request, response, scope)) return undefined;
      return readBody(response, limit);
    };
    try {
      const bytes = await withTimeout(read(), requestTimeoutMs);
      return controller.signal.aborted ? undefined : bytes;
    } catch {
      return undefined;
    } finally {
      controller.abort();
      activeControllers.delete(controller);
    }
  };

  const fetchIndex = async (): Promise<VoiceIndex | undefined> => {
    if (!recordedMode() || !scope) return undefined;
    const reference = indexReference(dependencies, documentLike);
    if (!reference || !VOICE_INDEX_REF.test(reference)) return undefined;
    const bytes = await fetchBytes(new URL(reference, scope.href), MAX_VOICE_INDEX_BYTES);
    if (!bytes || await digestBytes(bytes) !== reference.slice('./assets/voice-index.'.length, -'.json'.length)) {
      return undefined;
    }
    try {
      return parseVoiceIndex(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      return undefined;
    }
  };

  const loadIndex = async (): Promise<Map<string, ClipMetadata> | undefined> => {
    if (index) return index;
    if (!recordedMode()) return undefined;
    const pending = indexPromise ??= fetchIndex();
    try {
      const loaded = await pending;
      if (!loaded || !recordedMode()) return undefined;
      if (!index) {
        index = new Map(loaded.clips.map(([text, digest, bytes]) => [text, {
          digest, bytes, key: recordedCacheKey(text, loaded.profile),
        }]));
        emitState({ catalog: {
          saved: 0, bytesSaved: 0, total: index.size, totalBytes: loaded.totalBytes,
          attribution: loaded.attribution,
        } });
      }
      return index;
    } finally {
      if (indexPromise === pending) indexPromise = undefined;
    }
  };

  const fetchClip = async (clip: ClipMetadata): Promise<Blob | undefined> => {
    if (!recordedMode() || !scope || !online()) return undefined;
    const bytes = await fetchBytes(new URL(`./voice/${clip.digest}.opus`, scope.href), clip.bytes);
    if (!bytes || bytes.byteLength !== clip.bytes || !isOggOpus(bytes) || await digestBytes(bytes) !== clip.digest) {
      return undefined;
    }
    return new Blob([bytes], { type: VOICE_CLIP_TYPE });
  };

  const releaseSlot = (job: QueueJob): void => {
    if (activeJobs.delete(job) && job.bulk) activeBulk -= 1;
    pumpQueue();
  };

  const settleJob = (job: QueueJob, blob?: Blob): void => {
    if (pendingJobs.get(job.key) !== job) return;
    pendingJobs.delete(job.key);
    job.resolve(blob);
    job.finish();
    releaseSlot(job);
  };

  const runJob = async (job: QueueJob): Promise<void> => {
    if (!recordedMode()) {
      settleJob(job);
      return;
    }
    const existing = await withTimeout(cacheGet(job.key), cacheOperationMs);
    if (pendingJobs.get(job.key) !== job) return;
    if (cachedClip(existing)) {
      rememberClip(job.key, existing);
      markSaved(job.clip);
      settleJob(job, existing);
      return;
    }
    unmarkSaved(job.key);
    const fetched = recentClips.get(job.key) ?? await fetchClip(job.clip);
    if (pendingJobs.get(job.key) !== job) return;
    if (!fetched) {
      settleJob(job);
      return;
    }
    rememberClip(job.key, fetched);
    // Playback can use the verified bytes immediately; bulk progress waits for the write.
    job.resolve(fetched);
    const write = cachePut(job.key, fetched).then(saved => {
      if (saved) markSaved(job.clip);
    });
    releaseSlot(job);
    await withTimeout(write, cacheOperationMs);
    settleJob(job);
  };

  function pumpQueue(): void {
    while (activeJobs.size < MAX_CONCURRENT_REQUESTS && queue.length) {
      queue.sort((left, right) => right.priority - left.priority);
      const nextIndex = queue.findIndex(job => job.priority > 1 || activeBulk === 0);
      if (nextIndex < 0) return;
      const [job] = queue.splice(nextIndex, 1);
      activeJobs.add(job);
      if (job.bulk) activeBulk += 1;
      void runJob(job).catch(() => settleJob(job));
    }
  }

  const enqueue = (clip: ClipMetadata, priority: number, bulk = false): QueueJob => {
    const existing = pendingJobs.get(clip.key);
    if (existing) {
      existing.priority = Math.max(existing.priority, priority);
      if (priority > 1 && !activeJobs.has(existing)) existing.bulk = false;
      return existing;
    }
    const ready = Promise.withResolvers<Blob | undefined>();
    const done = Promise.withResolvers<void>();
    const job: QueueJob = {
      key: clip.key, clip, priority, bulk,
      ready: ready.promise, resolve: ready.resolve, done: done.promise, finish: done.resolve,
    };
    pendingJobs.set(job.key, job);
    queue.push(job);
    pumpQueue();
    return job;
  };

  const cancelQueue = (): void => {
    abortRequests();
    const jobs = [...pendingJobs.values()];
    queue.length = 0;
    pendingJobs.clear();
    activeJobs.clear();
    activeBulk = 0;
    for (const job of jobs) {
      job.resolve(undefined);
      job.finish();
    }
  };

  const fallbackAfterRecordedFailure = (text: string, token: number): void => {
    if (!isCurrent(token) || fallbackTokens.has(token)) return;
    fallbackTokens.add(token);
    if (browserAvailable) {
      setMessage('Recorded voice unavailable. Using browser voice.');
      speakBrowser(text, token);
    } else {
      setMessage('Recorded voice unavailable. Replay to try again.');
    }
  };

  const playRecorded = async (text: string, token: number): Promise<void> => {
    const started = typeof performance === 'undefined' ? Date.now() : performance.now();
    const remaining = (): number => Math.max(0, deadlineMs - (
      (typeof performance === 'undefined' ? Date.now() : performance.now()) - started
    ));
    const loaded = await withTimeout(loadIndex(), remaining());
    if (!loaded || remaining() <= 0 || !isCurrent(token)) {
      if (isCurrent(token)) fallbackAfterRecordedFailure(text, token);
      return;
    }
    const clip = loaded.get(text);
    if (!clip) {
      fallbackAfterRecordedFailure(text, token);
      return;
    }
    const cached = recentClips.get(clip.key);
    if (cached) {
      playAudio(cached, text, token, clip.key);
      return;
    }
    const blob = await withTimeout(enqueue(clip, 3).ready, remaining());
    if (!isCurrent(token) || fallbackTokens.has(token)) return;
    if (blob && remaining() > 0) {
      playAudio(blob, text, token, clip.key);
      return;
    }
    fallbackAfterRecordedFailure(text, token);
  };

  const play = (text: string): void => {
    stop();
    if (!text || !state.enabled) return;
    const token = generation;
    if (state.engine === 'browser') {
      if (browserAvailable) speakBrowser(text, token);
      else setMessage('Browser voice is unavailable. Follow the written prompt.');
      return;
    }
    if (!recordedAvailable) {
      if (browserAvailable) speakBrowser(text, token);
      else setMessage('Speech is unavailable. Replay when audio is available.');
      return;
    }
    void playRecorded(text, token).catch(() => {
      if (isCurrent(token)) fallbackAfterRecordedFailure(text, token);
    });
  };

  const stop = (): void => {
    generation += 1;
    fallbackTokens.clear();
    speechSynthesis?.cancel();
    const playback = activePlayback;
    activePlayback = undefined;
    if (playback) revokePlayback(playback);
  };

  const prepare = (texts: Iterable<string>): void => {
    if (!recordedMode()) return;
    const list = uniqueTexts(texts);
    void loadIndex().then(loaded => {
      if (!loaded || !recordedMode()) return;
      for (const text of list) {
        const clip = loaded.get(text);
        if (clip) void enqueue(clip, 2);
      }
    });
  };

  const downloadCatalog = (): void => {
    if (state.downloading || !recordedMode()) return;
    const token = ++downloadGeneration;
    emitState({ downloading: true, message: 'Downloading recorded voice catalog…' });
    void (async () => {
      const loaded = await loadIndex();
      if (token !== downloadGeneration) return;
      if (!loaded || !state.catalog) {
        emitState({ downloading: false, message: 'Recorded voice catalog could not load. Retry to continue.' });
        return;
      }
      for (const clip of loaded.values()) {
        if (token !== downloadGeneration) return;
        await enqueue(clip, 1, true).done;
      }
      if (token !== downloadGeneration) return;
      const { saved, total } = state.catalog;
      emitState({ downloading: false, message: saved === total ? 'Recorded voice catalog ready.' :
        `Recorded voice catalog incomplete: ${saved}/${total} clips saved. Retry to continue.` });
    })().catch(() => {
      if (token === downloadGeneration) {
        emitState({ downloading: false, message: 'Recorded voice catalog could not finish. Retry to continue.' });
      }
    });
  };

  const persist = (): void => {
    try {
      storage?.setItem(VOICE_PREFERENCE_KEY, state.enabled ? 'on' : 'off');
      storage?.setItem(VOICE_ENGINE_KEY, state.engine);
    } catch {
      // Voice settings are best effort and never gate practice.
    }
  };

  const setEnabled = (value: boolean): void => {
    const next = value && (neuralAvailable || browserAvailable);
    if (!next) {
      downloadGeneration += 1;
      stop();
      cancelQueue();
      state.downloading = false;
    }
    state.enabled = next;
    persist();
    setMessage(next
      ? state.engine === 'browser' ? (browserAvailable ? 'Using browser voice.' : 'Browser voice is unavailable. Follow the written prompt.')
        : neuralAvailable ? 'Using recorded voice.' : 'Recorded voice is unavailable in this browser.'
      : 'Spoken prompts off.');
    if (next && state.engine === 'neural') void loadIndex();
  };

  const setEngine = (engine: VoiceEngine): void => {
    if (state.engine === engine) return;
    downloadGeneration += 1;
    stop();
    cancelQueue();
    state.downloading = false;
    state.engine = engine;
    persist();
    setMessage(engine === 'browser'
      ? browserAvailable ? 'Using browser voice.' : 'Browser voice is unavailable. Follow the written prompt.'
      : neuralAvailable ? 'Using recorded voice.' : 'Recorded voice is unavailable in this browser.');
    if (engine === 'neural' && state.enabled) void loadIndex();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    downloadGeneration += 1;
    stop();
    cancelQueue();
    recentClips.clear();
    databasePromise = undefined;
  };

  // Read the release-bound index for size and attribution without fetching media.
  if (recordedMode()) void loadIndex();

  const controller: VoiceController = { state, play, stop, prepare, downloadCatalog, setEnabled, setEngine, dispose };
  emitState();
  return controller;
}
