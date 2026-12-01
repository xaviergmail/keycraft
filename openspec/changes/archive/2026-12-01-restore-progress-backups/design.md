# Design

## Context

See `proposal.md` for the motivation and `specs/local-progress/spec.md` for the observable contract. The current storage adapter reads `keycraft-midi-arcade-v1`; `openProgress` uses `normalizeProgress` directly after its recognized-shape checks, while `migrateProgress` is the forgiving wrapper that falls back to `createProgress()` for general startup recovery. The existing exporter emits the unversioned `{ exportedAt, application: "Keycraft", progress }` envelope, and `exportProgress` returns `void`, so it cannot report browser download completion. `App.svelte` keeps one `Progress` object for the lifetime of `Game`; the input and voice adapters are separate objects created on mount, and `Game` has a private saved-focus reference. Restore therefore has to preserve the progress object identity and avoid restarting those adapters.

## Goals / Non-Goals

**Goals:**

- Validate the actual export envelope and normalize supported current and legacy progress shapes entirely in memory before a Ready-only replacement.
- Preserve the current migration behavior and legacy fields while giving import a strict, non-destructive failure path.
- Consume the same serialized durable-authority boundary as `prevent-cross-tab-progress-loss`, distinguishing its persisted revision and replacement generation from local preview/Ready lifecycle guards.
- Make pending/unsaved work in the confirming tab visible and exportable before explicit replacement, preserve it on cancellation, refusal, or failed authority commit, and retire it only after durable success without replay.
- Verify fidelity, optional export consent, refusal and concurrent-edit safety, mirror-repair warnings, write-failure safety, lifecycle guards, reload outcomes, and voice/input isolation offline.

**Non-Goals:**

- No merge, conflict resolver, account, network upload, cross-origin synchronization, or voice-cache import.
- No replacement of the existing same-origin startup recovery policy.
- No restore while a drill, teaching example, summary, continuation, or admission decision is active.

## Decisions

### 1. Accept the actual export envelope and supported progress shapes

The supported import envelope is the existing `{ exportedAt, application: "Keycraft", progress }` shape. Require exact `application: "Keycraft"`, a parseable ISO `exportedAt`, and a `progress` object in a recognized current or legacy Keycraft shape, including the current `curriculum.courseV3` records and the legacy course/history forms understood by migration. No producer emits a `formatVersion` member, so do not invent or accept a `formatVersion: 1` alias; unknown envelope or progress version markers and unsupported shapes are refused. Validate the recognized shape before normalization and reject arbitrary non-empty objects rather than turning them into a blank restore.

**Alternative rejected:** accepting any object that happens to contain `progress` would turn mistyped files into blank restores or silently accept a future schema.

### 2. Separate strict import normalization from forgiving startup recovery

`openProgress` uses `normalizeProgress` directly after its recognized-shape check; it does not use the forgiving `migrateProgress` wrapper. `migrateProgress` remains the general-purpose recovery helper: it catches non-records or normalization failures and returns `createProgress()`, so an unreadable local save still leaves startup playable. The restore parser instead parses the actual export envelope, checks known current/legacy progress shapes and version markers, and invokes `normalizeProgress` through a strict tagged success/error path that never falls back to `createProgress()`. Canonicalize the candidate before preview, retain recognized legacy fields, and strip transient/audio/session keys if a file contains them.

The parser also returns a compact preview summary (export time, XP, exercise rows, admitted lessons, and representative spelled-key/mastery counts) alongside the candidate. The summary is derived data only; it is not assigned to the live `Progress` object.

### 3. Use a Ready-only, optional-export confirmation flow

Add a keyboard-accessible JSON file chooser and restore action in the progress panel. Disable the action unless `game.view().phase` is `ready`; guard the file-change and confirm handlers as well, so a phase race cannot commit a file. Read the selected file offline, parse it, and show the summary in a restore dialog without writing storage or changing `progress`.

The dialog includes an explicit **Export current progress** action (using the existing backup/download path) and a distinct **Replace progress** confirmation. If the confirming tab has pending/unsaved progress, the dialog warns that successful replacement discards it and keeps the current in-memory view exportable before confirmation. Export is optional: because `exportProgress` returns `void`, invoking it is best-effort and never gates replacement, and the UI does not detect browser download completion. Cancel, escape, file reselection, and a refusal or failed authority attempt clear the pending candidate while preserving the old save and in-memory work; the learner can choose the file again. Starting a drill or otherwise leaving Ready clears the pending candidate.

**Alternative rejected:** importing immediately on file selection is unsafe because the learner cannot inspect the normalized result or explicitly choose whether to preserve the old backup first.

### 4. Commit through the dependent serialized durable authority

Apply only after `prevent-cross-tab-progress-loss` supplies `replaceProgress(expectedRevision, replacement)` through its same serialized durable-authority boundary. At preview, capture the current durable `persistedRevision` and a separate local preview/Ready lifecycle guard. Normal saves advance `persistedRevision`; replacement generation is authority metadata that advances only after a successful replacement, never because of a local preview or lifecycle transition. At confirmation, re-check Ready and the local guard, then call compare-and-replace. The operation must reread the authority state inside the same serialized boundary before any replacement, reject a stale revision, and treat an unresolved recognized-legacy or irreconcilable stable-key write as a conflict. Invalid candidates and refused, unavailable, or failed authoritative writes are rejected before replacement.

If the authority commits, incrementing its replacement generation and durable revision, update the existing `Progress` object in place (preserving the reference held by `App.svelte` and `Game`) only after durability, refresh `Game`'s private saved-focus anchor to the new course focus, clear the pending dialog, and increment the view revision. Retire this confirming tab's old pending work without replay. If the authority commit succeeds but repairing the backward-readable stable projection fails, keep the replacement successful and show a persistence warning; do not report a refused write or roll back the authority state. Do not call `game.stop()`, `input.dispose()`, `input.start()`, `voice.dispose()`, or voice preparation.

On stale, conflict, invalid, refused, or failed authority results, leave the old object and persisted authority untouched, clear the candidate, and let the learner choose the file again. Prepared operations from prior replacement generations remain recovery data and cannot be applied. Other tabs retain old-generation work locally and exportably; #1's separate recovery path captures a stale batch only when encountered, never eagerly at replacement.

A local preview/Ready lifecycle guard is invalidated whenever a save or lifecycle transition makes the preview unsafe. This in-tab guard is separate from the durable revision check for another tab, and neither is the replacement generation.

### 5. Test storage and UI at separate boundaries, then verify in Chromium

Extend deterministic storage tests with the actual versionless export envelope, current and legacy progress shapes, strict refusal of `formatVersion` aliases and unknown versions, strict normalization, round-trip fidelity, expected-revision races, unresolved legacy conflicts, authority refusals, mirror-repair warnings, and injected write failures. Assert the original raw value and object identity remain unchanged for every refusal path; do not promise an export of an uncommitted imported candidate. Add focused UI tests or a browser harness for Ready-only gating, the pending-progress warning and current-view exportability, optional export without download-completion detection, explicit cancellation/refusal versus confirmed successful replacement (including pending-work retirement), short-commit play/reload guards, reselection, and status messages.

Run an actual Chromium check on a disposable offline origin: seed one profile with a representative progress object (including C and D natural-minor traces, mastery/admissions, exercise history, and legacy fields), export it, restore it in a clean profile, reload, and compare the visible progress. Confirm that a valid replacement can proceed without the optional export action. With pending/unsaved work in the confirming Ready tab, verify the warning names the discarded work and keeps the current view exportable; cancellation or refusal preserves it, while explicit successful replacement updates memory only after durability and retires that work without replay. Keep another tab's old-generation work local/exportable and verify #1's recovery path captures an encountered stale batch rather than eagerly writing it at replacement. Repeat with malformed, unsupported, stale, conflicted, or refused JSON and confirm the old save survives reload; keep voice preference, cached clip, MIDI, and held-note setup outside the imported payload and verify it is unchanged. The check must exercise a refused import, not only storage-level mocks.

## Risks / Trade-offs

- **[Risk]** A browser download can fail after the optional export button is pressed. → `exportProgress` returns `void`, so treat export as best-effort, never gate **Replace** on completion, and leave the original save untouched regardless.
- **[Risk]** Another tab or normal save changes progress between preview and confirmation. → Re-read the durable revision at the shared authority boundary and surface a stale message; never merge or overwrite.
- **[Risk]** The authority commits but the backward-readable projection cannot be repaired immediately. → Report successful replacement with a persistence warning, retain the authority state, and let the existing authority/reload repair path restore the mirror.
- **[Risk]** A legacy backup contains fields for audio or transient input. → Canonicalize only progress data and explicitly omit known transient/audio/session keys; voice and input storage are never read by restore.
- **[Risk]** A large or malformed file consumes time before feedback. → Parse once, bound the same arrays/history that normal migration bounds, and report failure before opening confirmation.

## Migration Plan

1. Land `prevent-cross-tab-progress-loss` and its serialized durable-authority boundary first; keep this change's local-progress delta additive and do not edit the canonical main spec.
2. Add strict storage parsing and replacement APIs around the actual versionless export envelope, retaining the existing save key, migration behavior, and supported current/legacy shapes; reject invented `formatVersion` aliases, unknown versions, and invalid shapes. No voice cache, account data, or storage key migration is needed.
3. Add the Ready-only UI and Game progress replacement hook. Offer export without making it a prerequisite or detecting download completion; use separate durable revision, replacement-generation, and local lifecycle guards, and hold the short confirmed commit against play or unsafe PWA reload. On any refusal, failure, stale/conflict result, cancellation, or reload before commit, the previous serialized save remains the recovery source.
4. Run deterministic tests and the offline Chromium round-trip/refusal check before release. Verify that reload reads the new authority/projection after success (including a mirror-repair warning) and the old save after refusal. Rollback is a coherent app release; no voice cache, account data, or storage key migration is needed.

## Open Questions

None. Envelope compatibility, Ready-only behavior, replacement ordering, and the cross-tab dependency are fixed by the proposal and delta specification.
