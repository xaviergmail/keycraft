import type { Progress } from './domain.ts';
import {
  applyProgressMutation,
  selectDaily,
  type DailyLedger,
  type ProgressMutation,
} from './progress-events.ts';
import { awardBadges } from './results.ts';

export const GENERATION_FIELD = '_keycraftGeneration';
export const SAVE_KEY = 'keycraft-midi-arcade-v1';
export const PROGRESS_DB = `${SAVE_KEY}-authority-v1`;

const META_KEY = 'authority';
const RECEIPT_WINDOW = 64;
const MAX_RECOVERY_RECORDS = 128;
const MAX_VOLATILE_RECOVERIES = 32;

export interface AuthorityView {
  progress: Progress;
  daily: DailyLedger;
  revision: number;
  generation: number;
}

export interface ProgressBatch {
  session: number;
  sequence: number;
  generation: number | null;
  events: readonly ProgressMutation[];
}

export interface RecoveryRecord {
  id: string;
  kind: 'recognized-legacy' | 'irreconcilable' | 'stale-batch';
  raw: string | null;
  candidate?: Progress;
  fingerprint: string;
  expectedRaw: string | null;
  observedAt: number;
  revision: number;
  generation: number;
  blocking: boolean;
  resolved: boolean;
  session?: number;
  sequence?: number;
  digest?: string;
  batch?: ProgressBatch;
}

export interface AuthorityTransaction {
  getMeta(): Promise<StoredMeta | null>;
  putMeta(value: StoredMeta): Promise<void>;
  getRecovery(id: string): Promise<RecoveryRecord | null>;
  putRecovery(value: RecoveryRecord): Promise<void>;
  listRecoveries(): Promise<readonly RecoveryRecord[]>;
  deleteRecovery(id: string): Promise<void>;
}

export interface AuthorityPersistence {
  transaction<T>(
    mode: 'readonly' | 'readwrite',
    callback: (transaction: AuthorityTransaction) => Promise<T> | T,
  ): Promise<T>;
  close?(): void;
}

export interface ProgressAuthorityOptions {
  getStorage: (() => Pick<Storage, 'getItem' | 'setItem'>) | Pick<Storage, 'getItem' | 'setItem'>;
  decode: (raw: string | null, at: number) => Progress;
  validateReplacement: (value: unknown, at: number) => Progress;
  indexedDB?: IDBFactory | AuthorityPersistence;
}

interface StoredReceipt {
  sequence: number;
  digest: string;
}

interface StoredSession {
  id: number;
  generation: number;
  watermark: number;
  receipts: StoredReceipt[];
  retired: boolean;
}

interface StoredHead {
  progress: Progress;
  daily: DailyLedger;
  revision: number;
  generation: number;
  expectedRaw: string;
  expectedFingerprint: string;
  lastMirroredRaw: string | null;
  mirroredRevision: number;
  mirroredGeneration: number;
  blockingRecoveryIds: string[];
}

interface StoredMeta {
  key: typeof META_KEY;
  head: StoredHead | null;
  nextSession: number;
  sessions: Record<string, StoredSession>;
  hasRecovery: boolean;
}

type StableRead = {
  ok: true;
  raw: string | null;
} | {
  ok: false;
  error: unknown;
};

const clone = <T>(value: T): T => {
  if (value === undefined || value === null) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // The progress model is JSON-shaped; use the JSON fallback for test doubles
      // and older browser implementations that do not clone an unknown field.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
};

const canonical = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
};

const digest = (value: unknown): string => {
  const source = canonical(value);
  let first = 2166136261;
  let second = 2654435761;
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    first ^= code;
    first = Math.imul(first, 16777619);
    second ^= code + index;
    second = Math.imul(second, 2246822519);
  }
  return `${source.length}:${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
};

const fingerprint = (raw: string | null): string => digest(raw);

const nowValue = (at?: number): number => (
  typeof at === 'number' && Number.isFinite(at) ? at : Date.now()
);

const storageFor = (
  source: ProgressAuthorityOptions['getStorage'],
): Pick<Storage, 'getItem' | 'setItem'> => {
  const storage = typeof source === 'function' ? source() : source;
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new Error('Browser storage is unavailable');
  }
  return storage;
};

const stableRead = (source: ProgressAuthorityOptions['getStorage']): StableRead => {
  try {
    return { ok: true, raw: storageFor(source).getItem(SAVE_KEY) };
  } catch (error) {
    return { ok: false, error };
  }
};

const stableWrite = (
  source: ProgressAuthorityOptions['getStorage'],
  raw: string,
): void => {
  storageFor(source).setItem(SAVE_KEY, raw);
};

const projectionBytes = (progress: Progress, generation: number): string => {
  return JSON.stringify(generation > 0 ? { ...progress, [GENERATION_FIELD]: generation } : progress);
};

const dailyFrom = (progress: Progress): DailyLedger => {
  const daily = progress.daily;
  if (!daily || typeof daily.date !== 'string') return {};
  return { [daily.date]: clone(daily) };
};

const viewFrom = (head: StoredHead, at: number): AuthorityView => {
  const progress = clone(head.progress);
  const daily = clone(head.daily);
  selectDaily(progress, daily, at);
  return { progress, daily, revision: head.revision, generation: head.generation };
};

const emptyMeta = (): StoredMeta => ({
  key: META_KEY,
  head: null,
  hasRecovery: false,
  nextSession: 1,
  sessions: {},
});

const sessionKey = (session: number): string => String(session);

const isFinitePositiveInteger = (value: unknown): value is number => (
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
);

const knownProjection = (head: StoredHead, raw: string | null): boolean => (
  raw === head.expectedRaw || raw === head.lastMirroredRaw
);

const normalizeMeta = (value: StoredMeta | null): StoredMeta => {
  if (!value) return emptyMeta();
  return {
    ...value,
    key: META_KEY,
    sessions: value.sessions ?? {},
    nextSession: isFinitePositiveInteger(value.nextSession) ? value.nextSession : 1,
  };
};

const recoveryId = (
  head: StoredHead,
  raw: string | null,
): string => `legacy:${head.generation}:${head.revision}:${fingerprint(raw)}`;

const makeRecovery = (
  head: StoredHead,
  raw: string | null,
  at: number,
  decode: ProgressAuthorityOptions['decode'],
): RecoveryRecord => {
  let candidate: Progress | undefined;
  let kind: RecoveryRecord['kind'] = 'irreconcilable';
  try {
    if (raw !== null) {
      candidate = decode(raw, at);
      kind = 'recognized-legacy';
    }
  } catch {
    // Keep malformed/unsupported bytes as an irreconcilable raw record.
  }
  const id = recoveryId(head, raw);
  return {
    id,
    kind,
    raw,
    ...(candidate ? { candidate } : {}),
    fingerprint: fingerprint(raw),
    expectedRaw: head.expectedRaw,
    observedAt: at,
    revision: head.revision,
    generation: head.generation,
    blocking: true,
    resolved: false,
  };
};

const makeStaleRecovery = (
  head: StoredHead,
  batch: ProgressBatch,
  batchDigest: string,
  at: number,
): RecoveryRecord => {
  const id = `stale:${batch.session}:${batch.sequence}:${batchDigest}`;
  return {
    id,
    kind: 'stale-batch',
    raw: null,
    fingerprint: batchDigest,
    expectedRaw: head.expectedRaw,
    observedAt: at,
    revision: head.revision,
    generation: head.generation,
    blocking: false,
    resolved: true,
    session: batch.session,
    sequence: batch.sequence,
    digest: batchDigest,
    batch: clone(batch),
  };
};

const receiptFor = (session: StoredSession, sequence: number): StoredReceipt | undefined => (
  session.receipts.find((receipt) => receipt.sequence === sequence)
);

const trimSessions = (meta: StoredMeta): void => {
  const entries = Object.entries(meta.sessions);
  const limit = 128;
  if (entries.length <= limit) return;
  const ordered = entries.sort(([, left], [, right]) => (
    Number(right.retired) - Number(left.retired) || left.id - right.id
  ));
  const remove = entries.length - limit;
  for (const [key] of ordered.slice(0, remove)) delete meta.sessions[key];
};

const trimRecoveries = async (
  transaction: AuthorityTransaction, head: StoredHead, preserve: string,
): Promise<void> => {
  const all = await transaction.listRecoveries();
  if (all.length <= MAX_RECOVERY_RECORDS) return;
  const excess = all.filter(record => record.id !== preserve)
    .sort((left, right) => left.observedAt - right.observedAt || left.id.localeCompare(right.id))
    .slice(0, all.length - MAX_RECOVERY_RECORDS);
  for (const record of excess) {
    await transaction.deleteRecovery(record.id);
    const index = head.blockingRecoveryIds.indexOf(record.id);
    if (index !== -1) head.blockingRecoveryIds.splice(index, 1);
  }
};

class NativeAuthorityPersistence implements AuthorityPersistence {
  private readonly factory: IDBFactory;
  private database: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;

  public constructor(factory: IDBFactory) {
    this.factory = factory;
  }

  private async openDatabase(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    if (this.opening) return this.opening;
    const request = this.factory.open(PROGRESS_DB, 1);
    const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
    let blocked = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore('meta', { keyPath: 'key' });
      database.createObjectStore('recovery', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('IndexedDB open blocked'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) { database.close(); return; }
      this.database = database;
      database.onversionchange = () => this.close();
      resolve(database);
    };
    this.opening = promise.finally(() => { this.opening = null; });
    return this.opening;
  }

  public async transaction<T>(
    mode: 'readonly' | 'readwrite',
    callback: (transaction: AuthorityTransaction) => Promise<T> | T,
  ): Promise<T> {
    const database = await this.openDatabase();
    const idbTransaction = database.transaction(['meta', 'recovery'], mode,
      mode === 'readwrite' ? { durability: 'strict' } : undefined);
    const metaStore = idbTransaction.objectStore('meta');
    const recoveryStore = idbTransaction.objectStore('recovery');
    const request = <V>(operation: IDBRequest<V>): Promise<V> => {
      const { promise, resolve, reject } = Promise.withResolvers<V>();
      operation.onsuccess = () => resolve(operation.result);
      operation.onerror = () => reject(operation.error ?? new Error('IndexedDB request failed'));
      return promise;
    };
    const transaction: AuthorityTransaction = {
      getMeta: async () => (await request(metaStore.get(META_KEY)) as StoredMeta | undefined) ?? null,
      putMeta: async value => { await request(metaStore.put(value)); },
      getRecovery: async id => (await request(recoveryStore.get(id)) as RecoveryRecord | undefined) ?? null,
      putRecovery: async value => { await request(recoveryStore.put(value)); },
      listRecoveries: async () => await request(recoveryStore.getAll()) as RecoveryRecord[],
      deleteRecovery: async (id) => { await request(recoveryStore.delete(id)); },
    };
    const completed = Promise.withResolvers<void>();
    idbTransaction.oncomplete = () => completed.resolve();
    idbTransaction.onabort = () => completed.reject(idbTransaction.error ?? new Error('IndexedDB transaction aborted'));
    let result: T;
    try {
      result = await callback(transaction);
    } catch (error) {
      try { idbTransaction.abort(); } catch { /* already aborted */ }
      await completed.promise.catch(() => undefined);
      throw error;
    }
    await completed.promise;
    return result;
  }

  public close(): void {
    this.database?.close();
    this.database = null;
    this.opening = null;
  }
}

/** A deterministic persistence seam for Node tests and embedders without IndexedDB. */
export function createMemoryAuthorityPersistence(initial?: {
  meta?: StoredMeta | null;
  recoveries?: readonly RecoveryRecord[];
}): AuthorityPersistence {
  let meta = clone(initial?.meta ?? null);
  let recoveryMap = new Map<string, RecoveryRecord>(
    (initial?.recoveries ?? []).map((record) => [record.id, clone(record)]),
  );
  let tail = Promise.resolve();
  const transaction = <T>(
    mode: 'readonly' | 'readwrite',
    callback: (transaction: AuthorityTransaction) => Promise<T> | T,
  ): Promise<T> => {
    const run = tail.then(async () => {
      let workingMeta = clone(meta);
      const workingRecovery = new Map<string, RecoveryRecord>(
        [...recoveryMap.entries()].map(([key, value]) => [key, clone(value)]),
      );
      const tx: AuthorityTransaction = {
        getMeta: async () => clone(workingMeta),
        putMeta: async (value) => { workingMeta = clone(value); },
        getRecovery: async (id) => clone(workingRecovery.get(id) ?? null),
        putRecovery: async (value) => { workingRecovery.set(value.id, clone(value)); },
        listRecoveries: async () => [...workingRecovery.values()].map(clone),
        deleteRecovery: async (id) => { workingRecovery.delete(id); },
      };
      const result = await callback(tx);
      if (mode === 'readwrite') {
        meta = workingMeta;
        recoveryMap = workingRecovery;
      }
      return result;
    });
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
  return { transaction };
}

export interface ProgressAuthority {
  open(
    rawAtSynchronousRead: string | null | undefined,
    at?: number,
  ): Promise<{ head: AuthorityView; session: number; basisGeneration: number | null }>;
  commit(
    batch: ProgressBatch,
    at?: number,
  ): Promise<
    | { head: AuthorityView; accepted: true; warning?: string }
    | { head: AuthorityView; accepted: false; reason: string }
  >;
  sync(at?: number): Promise<{ head: AuthorityView; warning?: string; recovery: boolean }>;
  replaceProgress(
    expectedRevision: number,
    replacement: unknown,
    at?: number,
  ): Promise<
    | { ok: true; head: AuthorityView; session: number }
    | { ok: false; reason: string; conflict?: boolean }
  >;
  retire(session: number): Promise<void>;
  recoveries(): Promise<readonly RecoveryRecord[]>;
  close(): void;
}

export function createProgressAuthority(options: ProgressAuthorityOptions): ProgressAuthority {
  let persistence: AuthorityPersistence | null = null;
  let closed = false;
  let lastHead: StoredHead | null = null;
  const volatileRecoveries = new Map<string, RecoveryRecord>();

  const getPersistence = async (): Promise<AuthorityPersistence> => {
    if (closed) throw new Error('Progress authority is closed');
    if (persistence) return persistence;
    const supplied = options.indexedDB ?? (globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB;
    if (supplied && typeof (supplied as AuthorityPersistence).transaction === 'function') {
      persistence = supplied as AuthorityPersistence;
      return persistence;
    }
    if (supplied && typeof (supplied as IDBFactory).open === 'function') {
      persistence = new NativeAuthorityPersistence(supplied as IDBFactory);
      return persistence;
    }
    throw new Error('IndexedDB is unavailable');
  };

  const addVolatile = (record: RecoveryRecord): void => {
    volatileRecoveries.set(record.id, clone(record));
    while (volatileRecoveries.size > MAX_VOLATILE_RECOVERIES) {
      const oldest = [...volatileRecoveries.values()].sort((left, right) => left.observedAt - right.observedAt)[0];
      if (!oldest) break;
      volatileRecoveries.delete(oldest.id);
    }
  };

  const createHead = (progress: Progress, raw: string | null): StoredHead => {
    const earned = awardBadges(progress);
    const stable = earned || raw === null ? projectionBytes(progress, 0) : raw;
    return {
      progress,
      daily: dailyFrom(progress),
      revision: 0,
      generation: 0,
      expectedRaw: stable,
      expectedFingerprint: fingerprint(stable),
      lastMirroredRaw: raw,
      mirroredRevision: raw === stable ? 0 : -1,
      mirroredGeneration: 0,
      blockingRecoveryIds: [],
    };
  };

  const issueSession = (meta: StoredMeta): StoredSession => {
    if (!isFinitePositiveInteger(meta.nextSession)) meta.nextSession = 1;
    const id = meta.nextSession;
    if (id >= Number.MAX_SAFE_INTEGER) throw new Error('Progress authority session space exhausted');
    meta.nextSession += 1;
    const generation = meta.head?.generation ?? 0;
    const session: StoredSession = { id, generation, watermark: 0, receipts: [], retired: false };
    meta.sessions[sessionKey(id)] = session;
    trimSessions(meta);
    return session;
  };

  async function saveRecovery(
    transaction: AuthorityTransaction, meta: StoredMeta, head: StoredHead, record: RecoveryRecord,
  ) {
    const previous = await transaction.getRecovery(record.id);
    if (!previous || (record.blocking && !previous.blocking)) {
      await transaction.putRecovery(record);
      await trimRecoveries(transaction, head, record.id);
    }
    if (record.blocking && !head.blockingRecoveryIds.includes(record.id)) head.blockingRecoveryIds.push(record.id);
    meta.hasRecovery = true;
  }

  function markMirrored(head: StoredHead) {
    head.lastMirroredRaw = head.expectedRaw;
    head.mirroredRevision = head.revision;
    head.mirroredGeneration = head.generation;
  }

  const open: ProgressAuthority['open'] = async (initialRaw, time) => {
    const at = nowValue(time);
    const store = await getPersistence();
    let candidate: RecoveryRecord | undefined;
    try {
      const result = await store.transaction('readwrite', async transaction => {
        const meta = normalizeMeta(await transaction.getMeta());
        const stable = stableRead(options.getStorage);
        if (!meta.head) {
          if (!stable.ok) throw stable.error;
          meta.head = createHead(options.decode(stable.raw, at), stable.raw);
        } else if (stable.ok && !knownProjection(meta.head, stable.raw)) {
          candidate = makeRecovery(meta.head, stable.raw, at, options.decode);
          await saveRecovery(transaction, meta, meta.head, candidate);
        }
        const head = meta.head;
        const session = issueSession(meta);
        const basisGeneration = initialRaw === head.expectedRaw ? head.generation
          : initialRaw === head.lastMirroredRaw ? head.mirroredGeneration : null;
        await transaction.putMeta(meta);
        return { head, session: session.id, basisGeneration };
      });
      lastHead = result.head;
      return { ...result, head: viewFrom(result.head, at) };
    } catch (error) {
      if (candidate) addVolatile(candidate);
      throw error;
    }
  };

  const commit: ProgressAuthority['commit'] = async (batch, time) => {
    const at = nowValue(time);
    const store = await getPersistence();
    let candidate: RecoveryRecord | undefined;
    try {
      const result = await store.transaction('readwrite', async transaction => {
        const meta = await transaction.getMeta();
        if (!meta?.head) throw new Error('Progress authority head is unavailable');
        const head = meta.head;
        const session = meta.sessions[sessionKey(batch.session)];
        const reject = (reason: string) => ({ accepted: false as const, reason, head });
        const batchDigest = digest(batch);
        if ((session && session.generation !== head.generation)
            || (batch.generation !== null && batch.generation !== head.generation)
            || (batch.generation === null && head.generation !== 0)) {
          await saveRecovery(transaction, meta, head, makeStaleRecovery(head, batch, batchDigest, at));
          await transaction.putMeta(meta);
          return reject('Progress was replaced in another tab. Export your current work, then reopen this tab.');
        }
        if (!session || session.retired) return reject('This save session is retired or no longer known. Export your current work before reopening.');
        if (!isFinitePositiveInteger(batch.sequence)) return reject('Batch sequence is invalid.');
        const receipt = receiptFor(session, batch.sequence);
        if (receipt) {
          return receipt.digest === batchDigest ? { accepted: true as const, head }
            : reject('Sequence was already used with different batch bytes.');
        }
        if (batch.sequence <= session.watermark) return reject('Sequence is older than the retained receipt window.');
        if (batch.sequence !== session.watermark + 1) return reject(`Batch sequence has a gap; expected ${session.watermark + 1}.`);
        if (!batch.events.length) return reject('Batch has no progress events.');

        const stable = stableRead(options.getStorage);
        if (stable.ok) {
          if (!knownProjection(head, stable.raw)) {
            candidate = makeRecovery(head, stable.raw, at, options.decode);
            await saveRecovery(transaction, meta, head, candidate);
          }
          // setItem can succeed even if the separate mirror metadata transaction aborts.
          if (stable.raw === head.expectedRaw) markMirrored(head);
        }
        for (const event of batch.events) applyProgressMutation(head.progress, event, head.daily);
        selectDaily(head.progress, head.daily, at);
        head.revision += 1;
        head.expectedRaw = projectionBytes(head.progress, head.generation);
        head.expectedFingerprint = fingerprint(head.expectedRaw);
        session.watermark = batch.sequence;
        session.receipts.push({ sequence: batch.sequence, digest: batchDigest });
        if (session.receipts.length > RECEIPT_WINDOW) session.receipts.shift();
        await transaction.putMeta(meta);
        return { accepted: true as const, head };
      });
      lastHead = result.head;
      return { ...result, head: viewFrom(result.head, at) };
    } catch (cause) {
      if (candidate) addVolatile(candidate);
      throw new Error('Authority transaction failed; retry the same batch.', { cause });
    }
  };

  const sync: ProgressAuthority['sync'] = async time => {
    const at = nowValue(time);
    const store = await getPersistence();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const uncaptured = [...volatileRecoveries.values()];
      let candidate: RecoveryRecord | undefined;
      let fromRead: StoredHead | undefined;
      let recovery = uncaptured.length > 0;
      try {
        const result = await store.transaction('readwrite', async transaction => {
          const meta = await transaction.getMeta();
          if (!meta?.head) throw new Error('Progress authority head is unavailable');
          const head = meta.head;
          fromRead = head;
          recovery ||= meta.hasRecovery;
          // Even if another writer has since changed the stable key, keep exact
          // bytes this tab already observed. Finish capture before any overwrite.
          if (uncaptured.length) {
            for (const record of uncaptured) await saveRecovery(transaction, meta, head, record);
            await transaction.putMeta(meta);
            return { head, captured: true };
          }
          const blocking = head.blockingRecoveryIds.length
            ? await Promise.all(head.blockingRecoveryIds.map(id => transaction.getRecovery(id))) : [];
          const stable = stableRead(options.getStorage);
          if (!stable.ok) throw stable.error;
          if (!knownProjection(head, stable.raw) && !blocking.some(record => record?.raw === stable.raw)) {
            candidate = makeRecovery(head, stable.raw, at, options.decode);
            await saveRecovery(transaction, meta, head, candidate);
            await transaction.putMeta(meta);
            return { head, captured: true };
          }
          // No async work between reading stable bytes and publishing the newest
          // head. Uncoordinated writers still do not participate in this lock.
          if (stable.raw !== head.expectedRaw) stableWrite(options.getStorage, head.expectedRaw);
          if (blocking.length || head.mirroredRevision !== head.revision || head.lastMirroredRaw !== head.expectedRaw) {
            for (const record of blocking) {
              if (record) await transaction.putRecovery({ ...record, resolved: true, blocking: false });
            }
            head.blockingRecoveryIds.length = 0;
            markMirrored(head);
            await transaction.putMeta(meta);
          }
          return { head, captured: false };
        });
        lastHead = result.head;
        for (const record of uncaptured) volatileRecoveries.delete(record.id);
        if (!result.captured) return { head: viewFrom(result.head, at), recovery };
      } catch (error) {
        if (candidate) addVolatile(candidate);
        lastHead = fromRead ?? lastHead;
        if (!lastHead) throw error;
        const warning = candidate || uncaptured.length
          ? 'Observed stable progress could not be durably captured. Retry saving to keep it before repair.'
          : error instanceof Error && error.message ? error.message : 'Progress projection could not be repaired.';
        return { head: viewFrom(lastHead, at), warning, recovery: recovery || Boolean(candidate) };
      }
    }
    if (!lastHead) throw new Error('Progress authority head is unavailable');
    return {
      head: viewFrom(lastHead, at),
      recovery: true,
      warning: 'Observed stable progress kept changing; projection remains pending.',
    };
  };

  const replaceProgress: ProgressAuthority['replaceProgress'] = async (expectedRevision, replacement, time) => {
    const at = nowValue(time);
    let candidate: RecoveryRecord | undefined;
    try {
      const store = await getPersistence();
      const result = await store.transaction('readwrite', async transaction => {
        const meta = await transaction.getMeta();
        if (!meta?.head) return { ok: false as const, reason: 'Progress authority head is unavailable.' };
        const head = meta.head;
        const stable = stableRead(options.getStorage);
        if (!stable.ok) return { ok: false as const, reason: 'Stable storage is unavailable.' };
        if (!knownProjection(head, stable.raw)) {
          candidate = makeRecovery(head, stable.raw, at, options.decode);
          await saveRecovery(transaction, meta, head, candidate);
          await transaction.putMeta(meta);
          return { ok: false as const, reason: 'An older tab changed the save. Retry saving to keep its copy before restoring.', conflict: true };
        }
        if (head.blockingRecoveryIds.length || volatileRecoveries.size) {
          return { ok: false as const, reason: 'Save recovery is pending. Retry saving before restoring.', conflict: true };
        }
        if (head.revision !== expectedRevision) return { ok: false as const, reason: 'Progress changed after you chose the backup.' };
        const normalized = options.validateReplacement(replacement, at);
        awardBadges(normalized);
        if (stable.raw === head.expectedRaw) markMirrored(head);
        for (const session of Object.values(meta.sessions)) {
          session.retired = true;
          session.receipts.length = 0;
        }
        head.progress = normalized;
        head.daily = dailyFrom(normalized);
        head.generation += 1;
        head.revision += 1;
        head.expectedRaw = projectionBytes(normalized, head.generation);
        head.expectedFingerprint = fingerprint(head.expectedRaw);
        const session = issueSession(meta);
        await transaction.putMeta(meta);
        return { ok: true as const, head, session: session.id };
      });
      if (!result.ok) return result;
      lastHead = result.head;
      return { ...result, head: viewFrom(result.head, at) };
    } catch (error) {
      if (candidate) addVolatile(candidate);
      return {
        ok: false, conflict: Boolean(candidate),
        reason: error instanceof Error && error.message ? error.message : 'The saved progress could not be replaced.',
      };
    }
  };

  const retire = async (session: number): Promise<void> => {
    const store = await getPersistence();
    await store.transaction('readwrite', async (transaction) => {
      const meta = await transaction.getMeta();
      if (!meta) return;
      const current = meta.sessions[sessionKey(session)];
      if (!current) return;
      current.retired = true;
      current.receipts = [];
      meta.sessions[sessionKey(session)] = current;
      trimSessions(meta);
      await transaction.putMeta(meta);
    });
  };

  const recoveries = async (): Promise<readonly RecoveryRecord[]> => {
    const volatile = [...volatileRecoveries.values()].map(clone);
    try {
      const store = await getPersistence();
      const durable = await store.transaction('readonly', async (transaction) => transaction.listRecoveries());
      const byId = new Map<string, RecoveryRecord>(durable.map((record) => [record.id, clone(record)]));
      for (const record of volatile) if (!byId.has(record.id)) byId.set(record.id, record);
      return [...byId.values()].sort((left, right) => left.observedAt - right.observedAt || left.id.localeCompare(right.id));
    } catch {
      return volatile.sort((left, right) => left.observedAt - right.observedAt || left.id.localeCompare(right.id));
    }
  };

  const close = (): void => {
    closed = true;
    persistence?.close?.();
    persistence = null;
  };

  return { open, commit, sync, replaceProgress, retire, recoveries, close };
}
