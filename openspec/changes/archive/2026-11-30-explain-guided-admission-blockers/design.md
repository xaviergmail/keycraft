# Design

## Context

The scheduler currently owns the admission predicates in `src/schedule.ts`, while `src/App.svelte` reconstructs only the per-key streak count for its guided message. The course already stores lesson mastery outcomes, per-spelling traces, admitted IDs, and the persisted `offerAfter` cooldown. See proposal.md and the guided-practice-pacing delta for the user-visible contract.

## Goals / Non-Goals

**Goals:**

- Make one schedule-owned evidence model serve both admission and the guided panel.
- Preserve the current ordering, thresholds, scoring, cooldown duration, and review/focus selection.
- Give the panel a stable state for blocked evidence, eligibility at the next existing exercise continuation/offer boundary, an active cooldown, and an exhausted catalog.
- Render criterion values and exact spelled keys as accessible, actionable text.

**Non-Goals:**

- Do not change mastery outcomes, score updates, admission timing, enrollments, or lesson recipes.
- Do not add a second persisted gate/status field or migrate progress data.
- Do not make the panel itself offer, accept, or decline a lesson.

## Decisions

1. **Centralize evidence next to the gate.** Add schedule-level shared evidence primitives that evaluate each admitted lesson from the existing lesson score, latest 20 mastery outcomes, and all `KEYS` traces. Keep raw keys in the projection and let the UI apply the existing `pretty()` formatter, so G♯ and A♭ remain separate records. `lessonMastered()` and `nextAdmission()` consume the shared scalar gate evidence without constructing presentation-only blocker or deficient-key lists on every hot boolean check; the guided status path materializes those richer details only when it is requested. A focused blocker follows the scheduler's current admitted-lesson priority (newest unfinished admission, then the earliest unfinished admission), while the full status retains all failing criteria for that lesson.

2. **Represent status as a non-persisted union.** Return one of `blocked`, `cooldown`, `ready`, or `exhausted`, carrying the relevant lesson evidence, next lesson, or `offerAfter` timestamp. `ready` means the next lesson is eligible to be offered at the next existing exercise continuation/offer boundary; it never starts or offers a lesson directly. Evaluate catalog exhaustion before blocker and cooldown states: when no unadmitted lesson remains, report `exhausted` regardless of current mastery or persisted/stale cooldown. That state may carry unfinished admitted entries as practice guidance, but they are not an admission blocker; scheduling still focuses unfinished entries and otherwise reviews. For a catalog with an unadmitted lesson, a future `offerAfter` is an active cooldown only when the current evidence gate passes. Once the timestamp expires, recompute current evidence and report `ready` or `blocked` without an expired-warning state or creating a new offer.

3. **Expose values, not only booleans.** The on-demand status evidence includes the bounded score, recorded recent outcomes toward 20, separate unaided successes toward 18, each key's current consecutive unaided streak, and deficient keys. The panel can therefore show `79/100`, `18/20 recorded outcomes; 18 unaided successes (18 required)`, and `G♯ 3/4` without deriving them independently or implying missing outcomes were attempted. It lists every failed criterion for the selected blocker, including multiple failed criteria at once.

4. **Keep presentation semantic and live.** Replace the single interpolated guidance sentence with an accessible status paragraph and lists in the existing guided panel. Use `pretty()` for key labels and an explicit local date/time for an active cooldown's expiry. Recompute from the status projection on normal game draws and schedule a lightweight refresh at `offerAfter` only while a cooldown is displayed; after expiry, clear cooldown text and show current evidence/eligibility without issuing an offer or changing the course.

5. **Test the projection and the surface separately.** Extend scheduler tests with score/recent/key failures, enharmonic key distinctions, an 18-recorded/18-unaided short window that remains blocked, earlier-review blockers, status precedence, cooldown expiry, and catalog exhaustion with both mastered and unmastered admitted lessons; assert that `nextAdmission()` still agrees with the status and that focus/review scheduling is unchanged. Reuse existing game tests for unchanged admission acceptance/decline behavior, adding only missing cases. Verify the actual guided panel in the running app with crafted progress for each status, including the short-window counts, 17/17-but-not-ready, G♯/A♭, cooldown-expiry, and exhausted-but-unmastered cases, because the existing Node suite has no Svelte DOM harness.

## Risks / Trade-offs

- **[Risk]** The UI can regress into stale cooldown text when the tab is idle. → **Mitigation:** schedule and clear a panel-only expiry refresh only for an active cooldown, then recalculate current evidence/eligibility without issuing an offer or retaining an expired warning.
- **[Risk]** A new evidence projection can accidentally diverge from legacy data handling or allocate presentation-only data on hot boolean checks. → **Mitigation:** reuse `lessonMastered`'s clamping and `KEYS` traversal, keep scalar gate evidence shared, materialize detailed lists only for status rendering, test missing traces as zero evidence, and assert parity with existing gate outcomes.
- **[Risk]** Long blocker lists may make the rail noisy. → **Mitigation:** show all failed criteria for the one current blocker, group deficient keys under that criterion, and keep the copy concise while retaining exact values.
- **[Risk]** Localized time strings can make browser assertions brittle. → **Mitigation:** test status data and stable text fragments in Node, then use a fixed sample cooldown for manual panel verification rather than asserting a locale-specific timestamp.

## Migration Plan

No data migration or rollout flag is needed. Ship the schedule projection and panel together; existing `Course` records remain valid because the status is computed from current fields. If the UI proves problematic, revert the panel consumer while retaining no new persisted state; the existing admission functions and cooldown data continue to work.

## Open Questions

None that affect the specified behavior or implementation approach.
