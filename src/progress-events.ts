import { localDate, type Daily, type Outcome, type Progress, type Selection, type RunScore } from './domain.ts';
import {
  applyCurriculumOutcome,
  applyTimingObservations,
  ensureKey,
  ensureLesson,
  presentIdentity,
  type PromptIdentity,
  type TimingObservation,
} from './record.ts';
import {
  awardBadges,
  challengeAttackAt,
  challengeClearAt,
  claimDailyAt,
  dailySnapshot,
  finishExercise,
} from './results.ts';
import { acceptAdmission, declineAdmission } from './schedule.ts';

export type { PromptIdentity } from './record.ts';

export type DailyLedger = Record<string, Daily>;

interface MutationBase {
  readonly id: string;
  readonly at: number;
}

export interface PresentationMutation extends MutationBase {
  readonly kind: 'presentation';
  readonly prompt: PromptIdentity;
  readonly explanation?: {
    readonly lesson?: boolean;
    readonly key?: boolean;
    readonly guidedLesson?: string;
  };
  readonly focus?: Selection;
}

export interface AdmissionMutation extends MutationBase {
  readonly kind: 'admission';
  readonly lessonId: string;
  readonly action: 'accept';
}

export interface CooldownMutation extends MutationBase {
  readonly kind: 'cooldown';
  readonly lessonId?: string;
}

export interface NoteAttackMutation extends MutationBase {
  readonly kind: 'note-attack';
  readonly date: string;
  readonly phase: 'ready' | 'playing' | 'feedback';
}

export interface RoundOutcomeMutation extends MutationBase {
  readonly kind: 'round-outcome';
  readonly attempt: string;
  readonly phase: 'miss' | 'terminal';
  readonly date: string;
  readonly prompt: PromptIdentity;
  readonly cleared: boolean;
  readonly firstTry: boolean;
  readonly recovered: boolean;
  readonly assisted: boolean;
  readonly manualHint: boolean;
  readonly outcome?: Outcome;
  readonly mastery?: Outcome;
  readonly points: number;
  readonly xp: number;
  readonly bestCombo: number;
  readonly responseMs?: number;
  readonly timingPrimary?: string;
  readonly timing?: readonly TimingObservation[];
}

export interface ExerciseSummaryMutation extends MutationBase {
  readonly kind: 'exercise-summary';
  readonly scopeKey: string;
  readonly label: string;
  readonly planned: number;
  readonly score: {
    readonly points: number;
    readonly xp: number;
    readonly clears: number;
    readonly errors: number;
    readonly skips: number;
    readonly bestCombo: number;
    readonly responseSamples: readonly number[];
  };
  readonly tested: readonly string[];
}

export interface DailyClaimMutation extends MutationBase {
  readonly kind: 'daily-claim';
  readonly date: string;
}

export type ProgressMutation =
  | PresentationMutation
  | AdmissionMutation
  | CooldownMutation
  | NoteAttackMutation
  | RoundOutcomeMutation
  | ExerciseSummaryMutation
  | DailyClaimMutation;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function capturedDate(value: string, at: number): string {
  return DATE_PATTERN.test(value) ? value : localDate(at);
}

function projectDaily(progress: Progress, daily: DailyLedger, date: string): void {
  const currentDate = progress.daily?.date;
  if (!currentDate || date >= currentDate) {
    const current = dailySnapshot(progress, date, daily);
    progress.daily = { ...current };
  }
}

function reducePresentation(progress: Progress, event: PresentationMutation): void {
  presentIdentity(progress, event.prompt, event.at);
  const course = progress.curriculum.courseV3;
  if (event.focus && course.admitted.includes(event.focus.lessonId)) {
    course.focus = { ...event.focus };
  }
  if (!event.explanation || !event.prompt.lessonId) return;
  const lesson = ensureLesson(course, event.prompt.lessonId);
  const key = ensureKey(course, event.prompt.lessonId, event.prompt.key);
  if (event.explanation.lesson) {
    lesson.explainedAt = Math.max(finite(lesson.explainedAt), event.at);
  }
  if (event.explanation.key) {
    key.explainedAt = Math.max(finite(key.explainedAt), event.at);
  }
  const guidedLesson = event.explanation.guidedLesson;
  if (guidedLesson && course.admitted.includes(guidedLesson) && !course.guidedExplained.includes(guidedLesson)) {
    course.guidedExplained.push(guidedLesson);
  }
}

function reduceRoundOutcome(progress: Progress, event: RoundOutcomeMutation, daily: DailyLedger): void {
  const date = capturedDate(event.date, event.at);
  const acceptedTiming = event.phase === 'terminal' && !event.assisted && !event.manualHint
    ? applyTimingObservations(progress, event.timing ?? [])
    : [];
  const responseMs = event.responseMs === undefined || event.timingPrimary === undefined
    ? undefined
    : acceptedTiming.some(sample => sample.key === event.timingPrimary && sample.value === event.responseMs)
      ? event.responseMs
      : undefined;
  const mastery = event.mastery ?? (event.phase === 'terminal' && event.firstTry ? event.outcome : undefined);
  if (mastery) {
    applyCurriculumOutcome(progress, event.prompt, mastery, event.at, event.firstTry, responseMs);
  }
  if (event.phase === 'terminal') {
    progress.xp = finite(progress.xp) + finite(event.xp);
    progress.bestStreak = Math.max(finite(progress.bestStreak), finite(event.bestCombo));
    progress.attempts = Math.max(0, Math.floor(finite(progress.attempts))) + 1;
    if (event.cleared) progress.correct = Math.max(0, Math.floor(finite(progress.correct))) + 1;
    const modeStats = progress.modeStats ?? (progress.modeStats = {});
    const mode = modeStats[event.prompt.mode] ?? (modeStats[event.prompt.mode] = { attempts: 0, correct: 0 });
    mode.attempts = Math.max(0, Math.floor(finite(mode.attempts))) + 1;
    if (event.cleared) mode.correct = Math.max(0, Math.floor(finite(mode.correct))) + 1;
    const keyStats = progress.keyStats ?? (progress.keyStats = {});
    const key = keyStats[event.prompt.key] ?? (keyStats[event.prompt.key] = { attempts: 0, correct: 0 });
    key.attempts = Math.max(0, Math.floor(finite(key.attempts))) + 1;
    if (event.cleared && event.firstTry) key.correct = Math.max(0, Math.floor(finite(key.correct))) + 1;
    if (event.cleared) challengeClearAt(progress, event.prompt.mode, date, daily);
    awardBadges(progress);
  }
  projectDaily(progress, daily, date);
}

function reduceSummary(progress: Progress, event: ExerciseSummaryMutation): void {
  const score: RunScore = {
    points: finite(event.score.points),
    xp: finite(event.score.xp),
    clears: Math.max(0, Math.floor(finite(event.score.clears))),
    errors: Math.max(0, Math.floor(finite(event.score.errors))),
    skips: Math.max(0, Math.floor(finite(event.score.skips))),
    combo: 0,
    bestCombo: Math.max(0, Math.floor(finite(event.score.bestCombo))),
    responseSamples: event.score.responseSamples.filter(value => Number.isFinite(value)),
  };
  finishExercise(progress, event.scopeKey, event.label, event.planned, score, new Set(event.tested));
}

export function applyProgressMutation(progress: Progress, event: ProgressMutation, daily: DailyLedger = {}): void {
  if (event.kind === 'presentation') {
    reducePresentation(progress, event);
    return;
  }
  if (event.kind === 'admission') {
    acceptAdmission(progress.curriculum.courseV3, event.lessonId, event.at);
    return;
  }
  if (event.kind === 'cooldown') {
    declineAdmission(progress.curriculum.courseV3, event.at);
    return;
  }
  if (event.kind === 'note-attack') {
    if (event.phase === 'ready' || event.phase === 'playing' || event.phase === 'feedback') {
      const date = capturedDate(event.date, event.at);
      challengeAttackAt(progress, date, daily);
      projectDaily(progress, daily, date);
    }
    return;
  }
  if (event.kind === 'round-outcome') {
    reduceRoundOutcome(progress, event, daily);
    return;
  }
  if (event.kind === 'exercise-summary') {
    reduceSummary(progress, event);
    return;
  }
  if (event.kind === 'daily-claim') {
    const date = capturedDate(event.date, event.at);
    const claimed = claimDailyAt(progress, date, daily);
    if (claimed) awardBadges(progress);
    projectDaily(progress, daily, date);
  }
}

export function selectDaily(progress: Progress, daily: DailyLedger, at: number): void {
  const date = localDate(at);
  const current = dailySnapshot(progress, date, daily);
  progress.daily = { ...current };
}
