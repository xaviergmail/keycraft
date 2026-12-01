import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createProgress,
  migrateProgress,
  openProgress,
  progressBackup,
} from '../src/storage.ts';
import type { Progress } from '../src/domain.ts';
import { createMemoryAuthorityPersistence, SAVE_KEY, type AuthorityPersistence } from '../src/progress-authority.ts';
import { applyProgressMutation, type NoteAttackMutation } from '../src/progress-events.ts';

const FIXED_NOW = Date.parse('2025-01-15T12:00:00Z');

const fixture = (name: string): unknown => JSON.parse(readFileSync(
  new URL(`./fixtures/${name}`, import.meta.url),
  'utf8',
));

function course(progress: Progress) {
  return progress.curriculum.courseV3;
}

test('creates a playable version-three default', () => {
  const progress = createProgress(FIXED_NOW);
  assert.equal(progress.curriculum.courseV3.version, 3);
  assert.deepEqual(progress.curriculum.courseV3.admitted, ['notes']);
  assert.deepEqual(progress.curriculum.courseV3.focus, { lessonId: 'notes', key: 'C' });
  assert.equal(progress.daily.date, '2025-01-15');
});

test('splits grouped v1 interval history by distance without mastery claims', () => {
  const progress = migrateProgress(fixture('legacy-progress-v1.json'), FIXED_NOW);
  const migrated = course(progress);
  assert.deepEqual(migrated.concepts.m2.rootTraces.C!.recent, [true, false, true]);
  assert.deepEqual(migrated.concepts.M2.rootTraces.C!.recent, [false, true]);
  assert.equal(migrated.concepts.m2.rootTraces.C!.mastery.length, 0);
  assert.deepEqual(migrated.admitted, ['notes']);
  assert.equal(migrated.focus?.lessonId, 'notes');
  assert.equal(progress.xp, 1200);
  assert.equal(progress.bestScores['chords:practice'], 320);
});

test('migrates v2 traces, spellings, focus, cooldown, and item IDs', () => {
  const progress = migrateProgress(fixture('legacy-progress-v2.json'), FIXED_NOW);
  const migrated = course(progress);
  assert.equal(migrated.focus?.lessonId, 'major');
  assert.equal(migrated.focus?.key, 'D');
  assert.equal(migrated.offerAfter, 1736942700000);
  assert.equal(migrated.concepts['natural-minor'].rootTraces['G#']!.points, 17);
  assert.equal(migrated.concepts['natural-minor'].rootTraces.Ab!.points, 52);
  assert.equal(migrated.concepts['natural-minor'].mastery.length, 0);
  assert.deepEqual(migrated.admitted, ['notes', 'm2', 'M2', 'm3', 'M3', 'P4', 'P5', 'major-triad', 'minor-triad', 'major']);
  assert.equal(migrated.admitted.includes('natural-minor'), false);
  assert.equal(Object.keys(migrated.items).length, 2);
  assert.equal(progress.xp, 1234);
  assert.equal(progress.daily.claimed, true);
});
test('does not derive guided introductions from a future V3 free-play trace', () => {
  const source = fixture('legacy-progress-v2.json') as Record<string, unknown>;
  source.curriculum = {
    courseV3: {
      version: 3,
      admitted: ['notes'],
      focus: { lessonId: 'notes', key: 'C' },
      guidedExplained: [],
      concepts: {
        'natural-minor': { explainedAt: FIXED_NOW, points: 90 },
      },
    },
  };
  const migrated = course(migrateProgress(source, FIXED_NOW));
  assert.deepEqual(migrated.guidedExplained, []);
});


test('does not overwrite an unreadable save and exposes recoverable bytes', async () => {
  let raw = '{not-json';
  const storage = {
    getItem: (key: string) => key === SAVE_KEY ? raw : null,
    setItem: (_key: string, value: string) => { raw = value; },
  };
  const opened = openProgress(() => storage, () => FIXED_NOW, createMemoryAuthorityPersistence());
  assert.match(opened.status.message, /could not be decoded/i);
  await opened.refresh();
  assert.match(opened.status.message, /could not be decoded/i);
  assert.equal(raw, '{not-json');
  assert.equal(opened.status.blocked, true);
  assert.equal((await opened.recovery()).original, raw);
  assert.equal(opened.progress.curriculum.courseV3.version, 3);
});

test('loads a versioned save and exports the local-date envelope', () => {
  const raw = JSON.stringify({ ...createProgress(FIXED_NOW), xp: 9 });
  const opened = openProgress(() => ({ getItem: () => raw, setItem: () => assert.fail('Opening progress synchronously wrote storage') }), () => FIXED_NOW);
  assert.equal(opened.progress.curriculum.courseV3.version, 3);

  const backup = progressBackup(opened.progress, FIXED_NOW);
  assert.equal(backup.filename, 'keycraft-progress-2025-01-15.json');
  const envelope = JSON.parse(backup.contents) as { exportedAt: string; application: string; progress: { xp: number } };
  assert.equal(envelope.application, 'Keycraft');
  assert.equal(envelope.progress.xp, 9);
  assert.equal(envelope.exportedAt, new Date(FIXED_NOW).toISOString());
  assert.deepEqual(Object.keys(envelope), ['exportedAt', 'application', 'progress']);
});

test('prefers a direct per-lesson trace over a grouped interval record', () => {
  const source = fixture('legacy-progress-v1.json') as Record<string, unknown>;
  const curriculum = source.curriculum as Record<string, unknown>;
  curriculum.m2 = { C: { recent: [false], points: 77, lastPracticed: FIXED_NOW - 1000 } };
  const migrated = course(migrateProgress(source, FIXED_NOW));
  assert.deepEqual(migrated.concepts.m2.rootTraces.C!.recent, [false]);
  assert.equal(migrated.concepts.m2.rootTraces.C!.points, 77);
});

test('recovers from storage access errors while leaving export available', async () => {
  const opened = openProgress(() => { throw new Error('denied'); }, () => FIXED_NOW, createMemoryAuthorityPersistence());
  assert.match(opened.status.message, /denied/i);
  await opened.refresh();
  assert.match(opened.status.message, /denied/i);
  assert.equal(opened.status.blocked, true);
  assert.equal(opened.status.retryable, true);
  const envelope = JSON.parse(progressBackup(opened.progress, FIXED_NOW).contents) as { progress: Progress };
  assert.equal(envelope.progress.curriculum.courseV3.version, 3);
});

test('retries a failed pending batch in the same tab without duplicating the optimistic attack', async () => {
  let raw: string | null = null;
  let fail = false;
  const memory = createMemoryAuthorityPersistence();
  const persistence: AuthorityPersistence = {
    transaction(mode, work) {
      return memory.transaction(mode, tx => work(fail ? {
        ...tx, putMeta: async () => { throw new Error('Write temporarily refused'); },
      } : tx));
    },
  };
  const opened = openProgress(() => ({
    getItem: () => raw,
    setItem: (_key, value) => { raw = value; },
  }), () => FIXED_NOW, persistence);
  await opened.refresh();
  const baseline = opened.persistedRevision!;
  const projected = raw;
  const attack: NoteAttackMutation = {
    id: 'first-attack', at: FIXED_NOW, date: opened.progress.daily.date, phase: 'ready', kind: 'note-attack',
  };

  fail = true;
  applyProgressMutation(opened.progress, attack);
  opened.save([attack]);
  await opened.refresh();
  const exported = JSON.parse(progressBackup(opened.progress, FIXED_NOW).contents) as { progress: Progress };
  assert.equal(exported.progress.daily.notes, 1);
  assert.equal(raw, projected);
  assert.equal(opened.persistedRevision, baseline);
  assert.equal(opened.hasPending, true);
  assert.equal(opened.status.blocked, true);
  assert.equal(opened.status.retryable, true);

  fail = false;
  await opened.refresh();
  assert.equal(opened.hasPending, false);
  assert.equal(opened.status.blocked, false);
  assert.equal(opened.persistedRevision, baseline + 1);
  assert.equal(opened.progress.daily.notes, 1);
  assert.equal((JSON.parse(raw!) as Progress).daily.notes, 1);
});

test('awards eligible legacy badges once across authority bootstrap and reopen', async () => {
  const persistence = createMemoryAuthorityPersistence();
  let raw = JSON.stringify({ xp: 500, attempts: 1, correct: 1 });
  const storage = () => ({
    getItem: () => raw,
    setItem: (_key: string, value: string) => { raw = value; },
  });
  const first = openProgress(storage, () => FIXED_NOW, persistence);
  assert.equal(first.progress.xp, 600);
  await first.refresh();
  assert.equal(first.progress.xp, 600);
  assert.equal((JSON.parse(raw) as Progress).xp, 600);

  const reopened = openProgress(storage, () => FIXED_NOW, persistence);
  await reopened.refresh();
  assert.equal(reopened.progress.xp, 600);
  assert.deepEqual(reopened.progress.achievements, ['first']);
});
