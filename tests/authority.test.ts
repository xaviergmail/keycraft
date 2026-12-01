import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createMemoryAuthorityPersistence,
  createProgressAuthority,
  type AuthorityPersistence,
  type ProgressBatch,
} from '../src/progress-authority.ts';
import { createProgress, migrateProgress, openProgress } from '../src/storage.ts';
import type { Progress } from '../src/domain.ts';
import { applyProgressMutation, type ProgressMutation } from '../src/progress-events.ts';

const NOW = new Date(2025, 0, 15, 12).getTime();
const DATE = '2025-01-15';

const strictDecode = (raw: string | null, at: number): Progress => {
  if (raw === null) return createProgress(at);
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('xp' in parsed)) {
    throw new Error('unsupported progress');
  }
  return migrateProgress(parsed, at);
};

const strictReplacement = (value: unknown, at: number): Progress => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('xp' in value)) {
    throw new Error('invalid replacement');
  }
  return migrateProgress(value, at);
};

const attack = (id: string, at = NOW): ProgressMutation => ({
  kind: 'note-attack',
  id,
  at,
  date: DATE,
  phase: 'ready',
});

const authority = (
  raw: { value: string | null },
  persistence: AuthorityPersistence = createMemoryAuthorityPersistence(),
) => createProgressAuthority({
  getStorage: () => ({
    getItem: () => raw.value,
    setItem: (_key: string, value: string) => { raw.value = value; },
  }),
  decode: strictDecode,
  validateReplacement: strictReplacement,
  indexedDB: persistence,
});

const batch = (
  session: number,
  sequence: number,
  generation: number | null,
  ...events: ProgressMutation[]
): ProgressBatch => ({ session, sequence, generation, events });

const baseRaw = (): { value: string | null } => ({ value: JSON.stringify(createProgress(NOW)) });

test('serializes sequence receipts, gaps, duplicate retries, and retirement', async () => {
  const raw = baseRaw();
  const persistence = createMemoryAuthorityPersistence();
  const progressAuthority = authority(raw, persistence);
  const opened = await progressAuthority.open(raw.value, NOW);

  const first = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('first')), NOW);
  assert.equal(first.accepted, true);
  assert.equal(first.head.revision, 1);

  const duplicate = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('first')), NOW);
  assert.equal(duplicate.accepted, true);
  assert.equal(duplicate.head.revision, 1);

  const conflicting = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('different')), NOW);
  assert.equal(conflicting.accepted, false);
  if (!conflicting.accepted) assert.match(conflicting.reason, /different|already used/i);

  const gap = await progressAuthority.commit(batch(opened.session, 3, opened.basisGeneration, attack('gap')), NOW);
  assert.equal(gap.accepted, false);
  if (!gap.accepted) assert.match(gap.reason, /gap|expected/i);

  await progressAuthority.retire(opened.session);
  const retired = await progressAuthority.commit(batch(opened.session, 2, opened.basisGeneration, attack('retired')), NOW);
  assert.equal(retired.accepted, false);
  if (!retired.accepted) assert.match(retired.reason, /retired|unknown/i);
  progressAuthority.close();
});

test('two authority instances preserve both commit orders and project the freshest head', async () => {
  for (const order of ['a-then-b', 'b-then-a'] as const) {
    const raw = baseRaw();
    const persistence = createMemoryAuthorityPersistence();
    const firstAuthority = authority(raw, persistence);
    const secondAuthority = authority(raw, persistence);
    const first = await firstAuthority.open(raw.value, NOW);
    const second = await secondAuthority.open(raw.value, NOW);
    const firstBatch = batch(first.session, 1, first.basisGeneration, attack(`${order}-a`));
    const secondBatch = batch(second.session, 1, second.basisGeneration, attack(`${order}-b`));

    if (order === 'a-then-b') {
      assert.equal((await firstAuthority.commit(firstBatch, NOW)).accepted, true);
      assert.equal((await secondAuthority.commit(secondBatch, NOW)).accepted, true);
    } else {
      assert.equal((await secondAuthority.commit(secondBatch, NOW)).accepted, true);
      assert.equal((await firstAuthority.commit(firstBatch, NOW)).accepted, true);
    }
    const synced = await firstAuthority.sync(NOW);
    assert.equal(synced.head.revision, 2);
    assert.equal(synced.recovery, false);
    assert.equal(JSON.parse(raw.value ?? '').daily.notes, 2);
    firstAuthority.close();
    secondAuthority.close();
  }
});

test('replacement advances generation and rejects old-generation retries', async () => {
  const raw = baseRaw();
  const progressAuthority = authority(raw);
  const opened = await progressAuthority.open(raw.value, NOW);
  const committed = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('before-replace')), NOW);
  assert.equal(committed.accepted, true);

  const staleRevision = await progressAuthority.replaceProgress(0, createProgress(NOW), NOW);
  assert.equal(staleRevision.ok, false);

  const replacement = createProgress(NOW);
  replacement.xp = 99;
  const replaced = await progressAuthority.replaceProgress(committed.head.revision, replacement, NOW);
  assert.equal(replaced.ok, true);
  if (!replaced.ok) return;
  assert.equal(replaced.head.generation, 1);
  assert.equal(replaced.head.revision, 2);
  assert.ok(replaced.session > opened.session);

  const oldRetry = await progressAuthority.commit(batch(opened.session, 2, 0, attack('old-generation')), NOW);
  assert.equal(oldRetry.accepted, false);
  const records = await progressAuthority.recoveries();
  assert.ok(records.some((record) => record.kind === 'stale-batch'));
});

test('captures malformed stable bytes before repairing and keeps volatile recovery on capture failure', async () => {
  const raw = baseRaw();
  const persistence = createMemoryAuthorityPersistence();
  let failures = 0;
  let refuseRecovery = false;
  const failingPersistence: AuthorityPersistence = {
    transaction: (mode, callback) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('temporary authority failure'));
      }
      return persistence.transaction(mode, transaction => callback(refuseRecovery ? {
        ...transaction, putRecovery: async () => { throw new Error('temporary recovery write failure'); },
      } : transaction));
    },
  };
  const progressAuthority = authority(raw, failingPersistence);
  const opened = await progressAuthority.open(raw.value, NOW);
  failures = 1;
  await assert.rejects(
    progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('retryable')), NOW),
    /retry the same batch/i,
  );
  const retried = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('retryable')), NOW);
  assert.equal(retried.accepted, true);

  raw.value = '{malformed';
  refuseRecovery = true;
  const blocked = await progressAuthority.sync(NOW);
  assert.equal(blocked.recovery, true);
  assert.match(blocked.warning ?? '', /capture|authority|temporary/i);
  assert.equal(raw.value, '{malformed');
  assert.ok((await progressAuthority.recoveries()).some((record) => record.raw === '{malformed'));

  // The failed capture must remain recoverable even if the old writer replaces it.
  raw.value = '{changed again';
  refuseRecovery = false;
  const repaired = await progressAuthority.sync(NOW);
  assert.equal(repaired.recovery, true);
  assert.equal(repaired.warning, undefined);
  assert.notEqual(raw.value, '{malformed');
  const records = await progressAuthority.recoveries();
  assert.ok(records.some((record) => record.raw === '{malformed' && record.resolved));
});

test('projection failure leaves authority committed and retries from its current head', async () => {
  const raw = baseRaw();
  let failWrites = false;
  const storage = {
    getItem: () => raw.value,
    setItem: (_key: string, value: string) => {
      if (failWrites) throw new Error('projection unavailable');
      raw.value = value;
    },
  };
  const progressAuthority = createProgressAuthority({
    getStorage: () => storage,
    decode: strictDecode,
    validateReplacement: strictReplacement,
    indexedDB: createMemoryAuthorityPersistence(),
  });
  const opened = await progressAuthority.open(raw.value, NOW);
  const committed = await progressAuthority.commit(batch(opened.session, 1, opened.basisGeneration, attack('projection-failure')), NOW);
  assert.equal(committed.accepted, true);
  failWrites = true;
  const failed = await progressAuthority.sync(NOW);
  assert.equal(failed.head.revision, 1);
  assert.match(failed.warning ?? '', /projection|unavailable/i);
  failWrites = false;
  const retried = await progressAuthority.sync(NOW);
  assert.equal(retried.warning, undefined);
  assert.equal(JSON.parse(raw.value ?? '').daily.notes, 1);
});

test('replacement preserves the old save on refusal and stays successful when only the mirror fails', async () => {
  const raw = baseRaw();
  let refuseCommit = false;
  let refuseMirror = false;
  const memory = createMemoryAuthorityPersistence();
  const store: AuthorityPersistence = {
    transaction(mode, callback) {
      return memory.transaction(mode, tx => callback(refuseCommit ? {
        ...tx, putMeta: async () => { throw new Error('Replacement write denied'); },
      } : tx));
    },
  };
  const storage = () => ({
    getItem: () => raw.value,
    setItem: (_key: string, value: string) => {
      if (refuseMirror) throw new Error('Mirror write denied');
      raw.value = value;
    },
  });
  const open = () => openProgress(storage, () => NOW, store);
  const page = open();
  await page.refresh();
  const previous = raw.value;
  const revision = page.persistedRevision!;
  const progress = page.progress;
  const replacement = { ...createProgress(NOW), xp: 800 };

  refuseCommit = true;
  assert.equal((await page.replaceProgress(revision, replacement)).ok, false);
  assert.equal(raw.value, previous);
  assert.equal(progress.xp, 0);
  assert.equal(page.persistedRevision, revision);
  refuseCommit = false;

  const legacy = JSON.stringify({ xp: 4000 });
  raw.value = legacy;
  assert.equal((await page.replaceProgress(revision, replacement)).ok, false);
  assert.equal(raw.value, legacy);
  assert.equal(progress.xp, 0);
  assert.equal(page.status.blocked, true);
  assert.equal(page.status.recovery, true);
  await page.refresh();
  assert.equal(raw.value, previous);

  refuseMirror = true;
  const result = await page.replaceProgress(revision, replacement);
  assert.ok(result.ok);
  assert.match(result.warning ?? '', /mirror write denied/i);
  assert.equal(page.progress, progress);
  assert.equal(progress.xp, 800);
  assert.equal(page.persistedRevision, revision + 1);
  assert.equal(raw.value, previous);
  assert.equal(page.status.blocked, true);

  const reopened = open();
  await reopened.refresh();
  assert.equal(reopened.progress.xp, 800);
  refuseMirror = false;
  await reopened.refresh();
  assert.equal(reopened.status.blocked, false);
  assert.equal((JSON.parse(raw.value!) as Progress).xp, 800);
});

test('work queued from the synchronous baseline cannot be retagged onto a replacement', async () => {
  const raw = baseRaw();
  const store = createMemoryAuthorityPersistence();
  const storage = () => ({
    getItem: () => raw.value,
    setItem: (_key: string, value: string) => { raw.value = value; },
  });
  const open = () => openProgress(storage, () => NOW, store);
  const active = open();
  await active.refresh();
  const early = open();  // Read the previous generation before authority bootstrap.
  assert.ok((await active.replaceProgress(active.persistedRevision!, { ...createProgress(NOW), xp: 900 })).ok);
  assert.equal((await active.recovery()).records.length, 0);
  const event = attack('before-bootstrap');
  applyProgressMutation(early.progress, event);
  early.save([event]);
  await early.refresh();

  assert.equal(early.status.blocked, true);
  assert.equal(early.hasPending, true);
  assert.equal(early.progress.daily.notes, 1);
  const recovery = await early.recovery();
  assert.ok(recovery.records.some(record => record.kind === 'stale-batch'));
  assert.equal((JSON.parse(raw.value!) as Progress).daily.notes, 0);
  assert.equal((JSON.parse(raw.value!) as Progress).xp, 900);
});

test('pre-bootstrap work rebases onto later ordinary revisions without a replacement', async () => {
  const raw = baseRaw();
  const store = createMemoryAuthorityPersistence();
  const storage = () => ({
    getItem: () => raw.value,
    setItem: (_key: string, value: string) => { raw.value = value; },
  });
  const open = () => openProgress(storage, () => NOW, store);
  const active = open();
  const early = open();
  await active.refresh();
  for (const id of ['first', 'second']) {
    const event = attack(id);
    applyProgressMutation(active.progress, event);
    active.save([event]);
    await active.refresh();
  }
  const queued = attack('before-bootstrap');
  applyProgressMutation(early.progress, queued);
  early.save([queued]);
  await early.refresh();

  assert.equal(early.status.problem, false);
  assert.equal(early.hasPending, false);
  assert.equal(early.progress.daily.notes, 3);
  assert.equal((JSON.parse(raw.value!) as Progress).daily.notes, 3);
});
