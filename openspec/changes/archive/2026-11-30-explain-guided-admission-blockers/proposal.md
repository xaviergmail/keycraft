# Proposal

## Why

This proposal addresses [GitHub issue #3](https://github.com/xaviergmail/keycraft/issues/3).

The guided panel currently reports only how many spellings pass the four-success streak for one lesson. It can therefore say `17/17` while the admission gate is blocked by the lesson score, recent-outcome threshold, or an earlier admitted lesson, and it gives no actionable distinction between a cooldown and insufficient evidence. Learners need a truthful explanation of the same evidence the scheduler already uses so they know what to practice without guessing.

## What Changes

- Add a shared admission-evidence view derived from the existing guided gate, covering the 80/100 lesson score, a full window of 20 classified outcomes with at least 18 unaided successes, and four consecutive unaided successes for each of the 17 spelled keys. When the recent-outcome criterion fails, report recorded outcomes toward 20 separately from unaided successes toward 18; never use a denominator that implies missing outcomes were attempted.
- Update the guided curriculum panel to name the current blocking lesson, list every unmet criterion and deficient spelling (including distinct G♯ and A♭ records), and expose earlier-review misses instead of implying that the newest lesson alone controls admission.
- Define `ready` as eligible for the next lesson offer at the next existing exercise continuation/offer boundary; it is not a new direct-start action.
- Distinguish an eligible next offer, an actively suppressed declined-offer cooldown, insufficient mastery evidence, and an exhausted catalog with no unadmitted lesson. When the cooldown expires, show current evidence/eligibility without a lingering expired warning or creating a new offer.
- Treat an exhausted catalog as unable to be blocked by unfinished material or persisted cooldown for a nonexistent next lesson. Guidance may still name unfinished material to practice, while scheduling remains unchanged (focus unfinished entries and otherwise review).
- Keep scoring, mastery thresholds, focus/review priority, offer timing, lesson contents, and enrollments unchanged; use accessible text and existing room conventions.
- Add scheduler/evidence tests and targeted guided-panel verification for threshold failures, short recent-outcome windows (for example, 18 recorded and 18 unaided), earlier misses, cooldown expiry, ready state, and exhausted catalogs with both mastered and unmastered admitted lessons; reuse existing game tests and add only missing cases.

## Capabilities

### New Capabilities

### Modified Capabilities

- `guided-practice-pacing`: expose truthful, actionable admission-blocker explanations while retaining the existing ordered admission gate and cooldown behavior.

## Impact

- `src/schedule.ts`: provide the shared admission evidence used by the gate and UI.
- `src/App.svelte`: render the current guided status and all blocking evidence in the guided panel.
- Nearby schedule/game/UI tests: cover criterion and spelling distinctions, earlier-review regressions, cooldown versus mastery, catalog exhaustion (including exhausted-but-unmastered guidance), and the rendered guided-panel states. Reuse existing game coverage and add only missing cases; no storage or scoring schema changes are expected.
