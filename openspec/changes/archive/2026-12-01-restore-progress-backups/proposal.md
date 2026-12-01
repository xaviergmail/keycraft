# Proposal

## Why

Issue [#2](https://github.com/xaviergmail/keycraft/issues/2) exposes a gap in KeyCraft's browser-local recovery story: learners can download a JSON backup, but cannot use it on another local browser profile or after a failed save. A restore path is needed now to make the existing export a real offline backup without risking an active save, session, or separately stored voice data.

## What Changes

- Add a local-only restore flow for JSON backups emitted by the current export, with strict envelope/shape/version checks and migration preview for supported current and legacy progress records before any state is changed.
- Make restore an explicit whole-progress replacement, never a merge or synchronization: at **Ready to play**, warn that approved replacement discards the confirming tab's pending/unsaved progress, keep that current view exportable before confirmation, and offer an optional export before **Replace** without requiring it or detecting browser download completion (`exportProgress` returns `void`).
- Restrict restore controls and commits to **Ready to play**; validate the complete file before touching persisted or in-memory progress, and report malformed, unsupported, migration, cancellation, stale/conflict, storage, and authority outcomes in understandable language.
- Compare-and-replace through the serialized durable authority boundary from `prevent-cross-tab-progress-loss`: capture the durable persisted revision (advanced by normal saves) plus separate local preview/Ready lifecycle guards, and advance replacement generation only after a successful replacement. Reject stale, invalid, refused, failed, or unresolved-legacy-conflict authority operations before replacement; cancel, refusal, or failed authoritative commit preserves the old save and in-memory work. A successful commit updates memory only after durability, retires this tab's old pending work without replay, and retains #1's rule that other tabs keep old-generation work local/exportable; stale batches are captured only when encountered by #1's separate recovery path, never eagerly written at replacement. Guard the short confirmed commit against starting play or an unsafe PWA reload; do not reset adapters or add an update policy.
- Preserve XP, separately spelled-key histories, guided admissions/mastery, legacy records, and exercise history across an offline cross-profile export → restore → reload; leave voice preferences/caches, MIDI, held notes, and other transient session state untouched.
- Add deterministic storage/UI coverage for valid round trips, optional prior export without download-completion detection, the pending-progress warning and current-view exportability, safe cancellation/refusal, confirmed success with pending-work retirement, authority conflicts and mirror repair warnings, concurrent edits, write failures, lifecycle guards, and actual Chromium verification of restore and refusal behavior.

## Capabilities

### New Capabilities

<!-- No new capability boundary; restore extends the existing local progress contract. -->

### Modified Capabilities

- `local-progress`: Define the supported current export envelope and current/legacy progress shapes, strict migration/validation, optional export before explicit Ready-only whole replacement, serialized authority/revision-generation safety, and preservation of unrelated browser-local state.

## Impact

The primary implementation areas are `src/storage.ts` (strict backup parsing, normalization, and the shared durable-authority compare-and-replace result), `src/App.svelte` (Ready-only file selection, preview, optional export, short-commit guard, and status UI), and `src/game.ts` (keeping the existing progress identity and guided focus coherent after a committed replacement). Extend `tests/storage.test.ts` and the browser verification surface without adding an account, network service, or cross-origin synchronization. The restore plan depends on the serialized authority boundary delivered by `prevent-cross-tab-progress-loss` and remains an additive delta against the current `local-progress` main spec.
