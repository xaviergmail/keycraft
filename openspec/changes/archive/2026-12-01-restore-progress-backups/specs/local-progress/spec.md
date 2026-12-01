# Spec Delta

## ADDED Requirements

### Requirement: Accept only supported backup envelopes
KeyCraft SHALL accept backups in the current export envelope `{exportedAt, application: "Keycraft", progress}` with a valid `exportedAt` and a progress object in a supported current or legacy Keycraft shape, including current `curriculum.courseV3` and migration-supported legacy course records. No `formatVersion` marker is part of the export contract; an invented `formatVersion: 1` alias, unknown envelope or progress version marker, or unsupported shape SHALL be refused.

#### Scenario: Recognize an existing exported envelope
- **WHEN** a file has the current `{exportedAt, application, progress}` envelope and supported legacy or current progress records
- **THEN** the app accepts the actual versionless export shape and prepares a normalized preview without changing the active or saved progress

#### Scenario: Refuse malformed or unsupported data
- **WHEN** JSON cannot be decoded, the application/timestamp is wrong, a `formatVersion` alias or unknown version is present, `progress` is missing or unrecognized, or a known record cannot be migrated
- **THEN** the app shows an understandable invalid, unsupported, or migration-failed state and leaves both the existing save and active session unchanged

### Requirement: Normalize recognized records without a fresh-save fallback
A valid backup SHALL be normalized with the existing migration rules, preserving recognized current and legacy records. The restore parser SHALL use a strict path around `normalizeProgress` and never call the forgiving `migrateProgress` fallback to turn a structurally invalid or failed migration into a new blank progress object.

#### Scenario: Preserve legacy and independent progress
- **WHEN** a supported backup contains XP, separate spelled-key traces, guided admissions/mastery, exercise history, and legacy fields
- **THEN** its preview and committed replacement retain those records, including ambiguous legacy history, without manufacturing mastery evidence

#### Scenario: Migration failure is non-destructive
- **WHEN** a recognized envelope contains data that the migration cannot normalize
- **THEN** the app reports the failure and does not write a replacement or mutate the in-memory progress

### Requirement: Restore only from Ready with explicit replacement consent
Restore SHALL be available only at Ready to play. Show the backup summary and require explicit whole-replacement confirmation. Warn when success will discard this tab's unsaved progress. Offer export of the current view; neither using export nor completing a download gates replacement. Cancellation, refusal, or failure before durable commit SHALL leave existing saved and in-memory work intact.

#### Scenario: Preview and cancel safely
- **WHEN** the learner selects a valid file at Ready while the confirming tab has pending/unsaved progress, optionally exports the current view, then cancels the replacement confirmation
- **THEN** the preview warns that successful replacement discards that work, keeps the current view exportable before confirmation, and leaves the original persisted and in-memory progress unchanged

#### Scenario: Confirmed replacement retires pending work
- **GIVEN** a valid preview in Ready and pending/unsaved work in the confirming tab
- **WHEN** the learner explicitly confirms and the authority commits
- **THEN** durability completes before in-memory progress updates, the confirming tab's pending work is retired without replay, and the replacement becomes active

#### Scenario: Do not interrupt a drill
- **WHEN** a learner is teaching, playing, in feedback, viewing a summary, or advancing and tries to restore
- **THEN** no file is committed or preview applied, and the current drill, held notes, input, and voice state continue normally

### Requirement: Replace through a durable expected-revision boundary
A confirmed restore SHALL require the durable revision captured at preview to match at the authority. Normal saves advance that revision; replacement generation advances only after success. Separate Ready guards invalidate pending work. Reject unresolved observed legacy divergences and stale, invalid, refused, or failed writes. Durability SHALL precede the in-memory update; mirror repair pending after authority commit is success with a warning.

#### Scenario: Concurrent progress makes confirmation stale
- **WHEN** another tab or normal save changes the persisted revision after preview but before confirmation
- **THEN** the app refuses the replacement with a stale-progress message and leaves the newer persisted and active values intact

#### Scenario: Durable authority write fails
- **WHEN** the expected revision still matches but the authority reports an unresolved observed legacy divergence, invalid/refused operation, or storage failure before committing the replacement
- **THEN** the app reports that restore was not applied, keeps the old persisted and in-memory progress, does not promise an export of the imported candidate, and lets the learner choose the file again

#### Scenario: A pending operation loses its local guard
- **WHEN** a save or lifecycle transition occurs after file preview and before confirmation
- **THEN** the pending operation is invalidated and cannot overwrite the newer state without a fresh file selection and confirmation

#### Scenario: Authority commits while mirror repair is pending
- **WHEN** the expected revision matches and the serialized authority commits the replacement but cannot immediately repair the backward-readable mirror
- **THEN** the app reports a successful replacement with a persistence warning, updates the active progress from the committed authority, and does not treat the replacement as refused

#### Scenario: Preserve old-generation work in another tab
- **WHEN** another tab has old-generation pending work while this tab successfully replaces progress
- **THEN** the other tab keeps that work local and exportable; #1's separate recovery path captures a stale batch only when encountered, not eagerly during replacement

#### Scenario: The short confirmed commit guards unsafe transitions
- **WHEN** a confirmed replacement is in its short serialized commit
- **THEN** starting play and an unsafe PWA reload are deferred until the result is known, while voice and input adapters are not reset and no new update policy is introduced

#### Scenario: Reload follows the authoritative outcome
- **WHEN** the app reloads after a successful replacement (including a mirror-repair warning) or after a stale, conflicted, invalid, refused, or failed replacement
- **THEN** reload reads the new replacement from the durable authority after success and the old saved value after refusal

### Requirement: Restore progress without importing unrelated local state
A successful restore SHALL work offline and update only the progress records represented by the backup. It SHALL not import or reset voice preferences or cached clips, MIDI connection state, held notes, or transient Game/session state, and a reload SHALL read the committed replacement on that origin after success or the previous value after refusal.

#### Scenario: Round-trip to another browser profile
- **WHEN** a learner exports progress from one profile, opens the app offline in another profile, restores the file, and reloads
- **THEN** XP, C and D natural-minor histories remain separate, guided admissions/mastery and exercise history are present, and recognized legacy records are still available

#### Scenario: Preserve voice and input isolation
- **WHEN** a valid restore is committed while independent voice settings, cached clips, MIDI, or held notes exist
- **THEN** those settings, caches, connections, and held notes remain as they were, with no voice preparation, MIDI restart, or session restart caused by restore
