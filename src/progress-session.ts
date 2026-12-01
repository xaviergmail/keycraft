import type { Progress } from './domain.ts';
import type { AuthorityView, ProgressAuthority, ProgressBatch } from './progress-authority.ts';
import { applyProgressMutation, selectDaily, type ProgressMutation } from './progress-events.ts';

type SaveStatus = {
  message: string;
  blocked: boolean;
  problem: boolean;
  retryable: boolean;
  recovery: boolean;
};

const BATCH_LIMIT = 64;

export function createProgressSession(
  progress: Progress,
  initialRaw: string | null | undefined,
  initialError: string | undefined,
  authority: ProgressAuthority,
  clock: () => number,
) {
  let status: SaveStatus = {
    message: initialError ?? 'Opening saved progress…', blocked: true, problem: Boolean(initialError),
    retryable: false, recovery: Boolean(initialError && typeof initialRaw === 'string'),
  };
  let listener: ((state: SaveStatus, progressChanged: boolean) => void) | undefined;
  let signal: (() => void) | undefined;
  let session: number | undefined;
  let generation: number | null = null;
  let persistedRevision: number | undefined;
  let viewedRevision: number | undefined;
  let viewedDay: string | undefined;
  let sequence = 1;
  let queued: ProgressMutation[] = [];
  let batch: ProgressBatch | undefined;
  let request = false;
  let running: Promise<void> | undefined;
  let replacing = false;
  let disposed = false;
  let refusal: string | undefined;

  function report(next: SaveStatus, changed = false) {
    status = next;
    if (!disposed) listener?.(next, changed);
  }

  function pending() { return Boolean(batch || queued.length); }

  function adopt(head: AuthorityView): boolean {
    persistedRevision = head.revision;
    if (head.generation !== generation || refusal ||
        (head.revision === viewedRevision && head.progress.daily.date === viewedDay)) return false;
    const view = head.progress;
    for (const event of batch?.events ?? []) applyProgressMutation(view, event, head.daily);
    for (const event of queued) applyProgressMutation(view, event, head.daily);
    selectDaily(view, head.daily, clock());
    for (const field in progress) if (!Object.hasOwn(view, field)) delete progress[field];
    Object.assign(progress, view);
    viewedRevision = head.revision;
    viewedDay = view.daily.date;
    return true;
  }

  function settled(head: AuthorityView, recovery: boolean, warning?: string, alreadyChanged = false) {
    const changed = adopt(head);
    const obsolete = generation !== head.generation;
    const unsaved = pending();
    const explanation = refusal ?? (obsolete
      ? 'Progress was replaced in another tab. Reopen this tab before saving new work.' : undefined);
    const message = explanation ?? warning ?? (unsaved ? 'Saving progress…' : 'Progress saved on this device.');
    report({
      message, blocked: unsaved || Boolean(warning), problem: Boolean(explanation || warning),
      retryable: Boolean(warning), recovery: recovery || Boolean(refusal),
    }, changed || alreadyChanged);
  }

  async function run() {
    while (request && !disposed && !replacing) {
      request = false;
      let checkpoint: AuthorityView | undefined;
      try {
        if (session === undefined) {
          const opened = await authority.open(initialRaw, clock());
          session = opened.session;
          generation = pending() && opened.head.generation > 0 ? opened.basisGeneration : opened.head.generation;
          checkpoint = opened.head;
          initialRaw = undefined;
        }
        while (pending() && !refusal && !disposed && !replacing) {
          batch ??= { session, sequence, generation, events: queued.splice(0, BATCH_LIMIT) };
          const result = await authority.commit(batch, clock());
          checkpoint = result.head;
          if (!result.accepted) {
            refusal = result.reason;
            break;
          }
          batch = undefined;
          sequence += 1;
          signal?.();
        }
        if (!disposed) {
          const result = await authority.sync(clock());
          settled(result.head, result.recovery, result.warning);
        }
      } catch (error) {
        const changed = checkpoint ? adopt(checkpoint) : false;
        const detail = error instanceof Error && error.message ? ` ${error.message}` : '';
        const recovery = status.recovery || pending() || (await authority.recoveries()).length > 0;
        report({
          message: refusal ?? `Progress could not be saved. Your current work is still available to export.${detail}`,
          blocked: true, problem: true, retryable: true,
          recovery,
        }, changed);
      }
    }
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    request = true;
    if (!running && !replacing) {
      report({ ...status, blocked: true, message: status.blocked ? status.message : 'Checking saved progress…' });
      running = Promise.resolve().then(run).finally(() => {
        running = undefined;
        if (request && !replacing && !disposed) void refresh();
      });
    }
    return running ?? Promise.resolve();
  }

  return {
    progress,
    get status() { return status; },
    get persistedRevision() { return persistedRevision; },
    get hasPending() { return pending(); },
    watch(onChange: typeof listener, onCommit?: () => void) {
      listener = onChange;
      signal = onCommit;
      void refresh();
    },
    save(events: readonly ProgressMutation[]) {
      if (disposed || !events.length) return;
      queued.push(...events);
      report({ ...status, blocked: true, message: refusal ?? 'Saving progress…' }, true);
      if (!refusal) void refresh();
    },
    refresh,
    async recovery() {
      const work = pending() ? { batch, events: [...queued] } : undefined;
      const records = await authority.recoveries().catch(() => []);
      return {
        records,
        ...(initialError && typeof initialRaw === 'string' ? { original: initialRaw } : {}),
        ...(work ? { pending: work } : {}),
      };
    },
    async replaceProgress(expectedRevision: number, value: unknown) {
      if (disposed || replacing) return { ok: false as const, reason: 'The save is not ready to be replaced.' };
      replacing = true;
      try {
        await running;
        const result = await authority.replaceProgress(expectedRevision, value, clock());
        if (!result.ok) {
          if (result.conflict) report({ message: result.reason, blocked: true, problem: true, retryable: true, recovery: true });
          return result;
        }
        session = result.session;
        generation = result.head.generation;
        sequence = 1;
        batch = undefined;
        queued = [];
        refusal = undefined;
        const changed = adopt(result.head);
        signal?.();
        // Authority success is final, even if syncing the legacy projection fails.
        let warning: string | undefined;
        try {
          const projected = await authority.sync(clock());
          warning = projected.warning;
          settled(projected.head, projected.recovery, warning, changed);
        } catch {
          warning = 'Progress is saved, but the compatibility copy needs repair.';
          settled(result.head, status.recovery, warning, changed);
        }
        return { ok: true as const, warning };
      } catch {
        return { ok: false as const, reason: 'The saved progress could not be replaced. Your existing progress was kept.' };
      } finally {
        replacing = false;
        if (request) void refresh();
      }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      listener = undefined;
      signal = undefined;
      try {
        await running;
        if (session !== undefined) await authority.retire(session);
      } catch {
        // Unloading is best-effort. Old authority sessions cannot become new ones.
      } finally {
        authority.close();
      }
    },
  };
}
