# Proposal

## Why

Issue [#1](https://github.com/xaviergmail/keycraft/issues/1) exposes a data-loss boundary: `openProgress()` loads one tab-local snapshot and `save()` replaces the shared `keycraft-midi-arcade-v1` value, so two active tabs can erase one another's clears, XP, daily claims, history, and mastery evidence. The installable/offline contract intentionally permits an older tab to remain open while another tab updates, and older releases cannot be expected to honor a new lock.

## What Changes

- Make one origin-local IndexedDB database the durable authority for sequenced semantic mutation batches and compare-and-replace. A single readwrite transaction reads the current head, applies a batch exactly once, advances its revision, and records bounded deduplication state. There is no per-operation localStorage journal and no Web Locks dependency.
- Keep `keycraft-midi-arcade-v1` as the existing plain, backward-readable localStorage projection. Projection is serialized through a reread of the newest committed IndexedDB head, so delayed completions cannot mirror an older head. A crash between the authority transaction and the projection is repaired on the next cooperating open; the two stores are not promised to be atomic.
- Protect only the last good coordinated head and legacy snapshots actually observed after coordination begins. Retain raw and recognizable candidates for separate recovery export, never trust a copied revision marker when the stable bytes differ, and do not promise to reconstruct writes that happened before first bootstrap or while no cooperating page observed them. An older release cannot overwrite IndexedDB.
- Journal semantic presentation, admission/cooldown, note-attack, first-miss, terminal outcome, claim, and exercise-summary events. First misses commit even when a round is abandoned; a later clear is distinct and does not duplicate mastery. Daily note attacks count independently of terminal rounds, using the existing local-date reward semantics. Summaries continue through existing bounded history; continuation evaluation and held notes stay transient.
- Preserve the existing `{exportedAt, application: "Keycraft", progress}` export envelope. A conflicting/raw legacy version or pending recovery record is a separate recovery export, not an extra member of the ordinary backup. If IndexedDB is unavailable, keep playable in-memory work unsaved and never fall back to a stale whole-object localStorage write.
- Define `replaceProgress(expectedRevision, replacement)` inside the same authority boundary. A mismatch, unresolved observed legacy conflict, invalid replacement, or failed authority transaction leaves the old head unchanged. Once the authority transaction succeeds, a repairable localStorage projection error is a warning rather than rollback or replacement failure. Only replacement advances the save generation; ordinary batches advance revision.
- Keep deduplication bounded with durable session watermarks and retirement tombstones so a retired session cannot retry as a new one. An observed legacy divergence blocks replacement and a clean update boundary only until its raw bytes are durably captured and the newest projection is repaired; afterward retain a separate recovery download and nonblocking notice without automatic merging or new conflict-resolution UI. If either write fails, leave the candidate untouched where possible and keep the blocking/unsaved warning. Downloading a backup alone never unlocks automatic reload. Do not add unused UI.

## Capabilities

### New Capabilities

<!-- None. -->

### Modified Capabilities

- `local-progress`: coordinate same-origin tabs with an IndexedDB-authoritative semantic commit protocol, protected observed legacy-write recovery, conflict/export behavior, and a serialized replacement boundary while preserving existing migration, scoring, and export guarantees.

## Impact

- Persistence and migration: `src/storage.ts`, one origin-local IndexedDB authority, and the stable `keycraft-midi-arcade-v1` localStorage projection.
- Mutation lifecycle: `src/game.ts`, `src/record.ts`, `src/results.ts`, and related domain types/tests for presentation, outcomes, note attacks, summaries, admissions, cooldowns, counters, histories, mastery evidence, and daily claims.
- Startup/update integration: `src/App.svelte` and the existing offline/update safety boundary. `App.svelte` still constructs `Game` from synchronous `openProgress()`; asynchronous authority bootstrap must not overwrite a head with blank/stale data or silently retag queued work to a later replacement generation. Existing status and export affordances are reused; no new UI is required.
- Tests: storage, game, record/results, failure/recovery, and browser regressions using two real pages in one browser context and origin, both commit orders, an active legacy writer, authority/projection failures, and reload safety. No account, server, or remote coordination service is introduced.
