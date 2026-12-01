# local-progress Specification

## Purpose

Keep KeyCraft playable without an account and carry verifiable browser-local progress into the rebuilt app without silently resetting or inflating it.

## Requirements

### Requirement: Preserve same-origin progress with stable identifiers
The app SHALL bootstrap from `keycraft-midi-arcade-v1` at the same origin, seed or reconcile one IndexedDB authority, and project or repair a versioned, backward-readable save without rolling back an authoritative commit. Preserve XP, totals, high scores, key/mode stats, lesson and item IDs, timestamps, response times, badges, daily claim state, guided position and cooldown, and up to ten historical snapshots. Keep cached voice and voice preferences separate.

#### Scenario: Migrate a previous course and keep its scores
- **GIVEN** a valid `curriculum.courseV2` save with lesson (`concepts`), key (`rootTraces` or older `roots`), variant (`items`), and `pacing` or older `focus` records
- **WHEN** the rebuild loads it on the same origin
- **THEN** retain the lesson scores, spelled roots, item records, recent results, explanation and recall timestamps, historical charts, and timing/retention inputs
- **AND** preserve explicit legacy `points`; where only boolean `recent` exists, initialize visible score as `min(100, cleanCount × 100/8)`; retain original history when its identity is ambiguous
- **AND** keep legacy fields that the prior app can still read, including existing `bestScores` keys and `freeDrills` metadata; write classified outcomes separately rather than inserting them into legacy boolean arrays

#### Scenario: Preserve independently selected speech settings
- **WHEN** the user had previously saved `keycraft-spoken-prompts` or `keycraft-voice-engine`
- **THEN** retain `on` or `off` and explicit `browser` or `neural` preferences if usable; a saved mute is not turned on by migration

#### Scenario: A migrated legacy course receives coordinated outcomes
- **GIVEN** a valid v1/v2 save with legacy records, history, best scores, free-drill metadata, and no classified mastery
- **WHEN** two pages commit new semantic outcomes
- **THEN** legacy data remains readable, classified outcomes stay separate, and a previous release can parse the stable projection

### Requirement: Migrate older grouped curriculum records without guesses
When no `courseV2` is present, the app SHALL also recognize older per-lesson and legacy interval-group histories. Carry forward chronological results and known keys from finite `lastPracticed` timestamps, use the original lesson IDs and interval semitone keys, and do not create per-key evidence when the source does not identify a key.

#### Scenario: Split an older interval group by actual distance
- **WHEN** a save contains `curriculum.seconds` with `intervalHistory` entries for distances 1 and 2
- **THEN** map distance 1 to `m2` and distance 2 to `M2` independently, preserving their separate chronological results at each recognized spelled root
- **AND** the other groups are `thirds` for 3/4, `perfect-intervals` for 5/7, `sixths` for 8/9, `seventh-intervals` for 10/11, and `tritone-octave` for 6/12; prefer a stored per-lesson entry when present
- **AND** in the migrated legacy score trace use up to the newest ten boolean results, ordered by source time, with the latest source timestamp as the legacy answered/presented date

### Requirement: Restore the guided frontier conservatively
Persist the explicit ordered guided admissions, focused lesson/key, and any active cooldown. For a legacy save use a valid `pacing` focus or older `focus` as a migration anchor; reconstruct only the contiguous presented prefix up to that anchor. Without a usable anchor keep the default note-recognition path. Legacy flags, histories without assistance provenance, and XP SHALL NOT certify full mastery.

#### Scenario: Do not silently enroll independently played material
- **GIVEN** a legacy save records every lesson through Major scale, a saved focus on its D key, and unrelated Tritone substitute practice
- **WHEN** the rebuild first opens the guided path
- **THEN** restore the prefix through Major scale and the saved D focus for its first eligible focus prompt; preserve the later result outside the guided path
- **AND** if an earlier lesson has no trace, stop the inferred prefix at that gap (with note recognition always admitted) and preserve score data beyond the gap for future admission or Free Play
- **AND** existing traces and `pacing.outcomes` remain available as history but cannot meet all the new mastery evidence requirements without classified attempts

### Requirement: Continue playing when storage is unavailable
The app SHALL recover independently from corrupt or unsupported save data and storage read/write failures. Use usable fields when possible and maintain a playable in-memory session otherwise. Explain if progress cannot be saved. An unsuccessful migration SHALL not erase the previous saved value. No account or network service is required for practice, scoring, or export.

#### Scenario: Storage blocked or a save is unreadable
- **WHEN** local storage throws or cannot decode a previous save
- **THEN** initialize playable state, make progress for this page session, and allow export of readable in-memory data without pretending it was persisted
- **AND** a reload does not claim missing legacy records were migrated

### Requirement: Export usable browser-local progress
Export progress SHALL download JSON as `keycraft-progress-YYYY-MM-DD.json`, using the local calendar date in the file name and the envelope `{exportedAt, application: "Keycraft", progress}`. Include current progress and migrated histories, not audio blobs or transient held notes. Explain that browser storage is origin-local; exporting is a backup, not automatic cross-host migration.

#### Scenario: Check the exported score by spelled key
- **WHEN** the learner plays C and D natural minor and exports from the rebuilt app
- **THEN** the envelope uses an ISO timestamp and the `progress` data contains both separate key histories along with the saved guided state and exercise scores
- **AND** serving the app from a different origin does not make that data appear there automatically

### Requirement: Use one IndexedDB authority for semantic batches
The app SHALL apply each sequenced semantic batch and compare-and-replace in one origin-local IndexedDB readwrite transaction. The transaction SHALL own the head, revision, session watermarks, bounded deduplication, and recovery records; no per-operation localStorage journal or Web Locks dependency is used.

#### Scenario: Page A commits before page B
- **GIVEN** two real pages in one browser context and origin loaded revision R, each with a distinct valid scored round
- **WHEN** page A commits and then page B commits, followed by a cooperating reload
- **THEN** both outcomes are present exactly once and the revision reflects both commits; page B's stale snapshot has not erased page A's outcome

#### Scenario: Page B commits before page A
- **GIVEN** two real pages in one browser context and origin loaded revision R, each with a distinct valid scored round
- **WHEN** page B commits and then page A commits, followed by a cooperating reload
- **THEN** both outcomes are present exactly once and the revision reflects both commits; page A's stale snapshot has not erased page B's outcome

#### Scenario: Sequenced retries stay bounded
- **GIVEN** a session has an accepted sequence watermark and a bounded recent receipt window
- **WHEN** it retries an accepted batch, reuses a sequence with different bytes, or sends a gap
- **THEN** the matching retry is a no-op, the conflicting reuse is rejected, and the gap remains pending
- **AND** after the session is retired, its later batches are rejected rather than accepted as a new session

### Requirement: Project only the newest committed head
The app SHALL retain `keycraft-midi-arcade-v1` as a backward-readable localStorage projection. Every cooperating projection attempt SHALL reread the newest IndexedDB head before writing, so a delayed completion cannot mirror an older head; the two stores are not atomic.

#### Scenario: Delayed projection cannot overwrite a newer commit
- **GIVEN** page A has a delayed projection callback for revision R+1 and page B commits revision R+2
- **WHEN** both callbacks attempt projection
- **THEN** the final stable bytes are the projection of R+2, because A's callback rereads the current head instead of writing captured R+1 bytes

#### Scenario: A crash between stores is repaired
- **GIVEN** an authority transaction commits a new head but the browser crashes before its localStorage projection completes
- **WHEN** a cooperating page next opens
- **THEN** it treats IndexedDB as authoritative, repairs the stable key from the newest head, and does not roll the head back to the older projection

### Requirement: Protect only observed legacy divergences
The app SHALL compare actual stable bytes with the last exact coordinated projection and retain differing observed raw and recognizable candidates. A divergence is unresolved only until recovery capture and newest-head projection repair both commit; afterward its separate recovery record and notice are nonblocking. Copied revision markers and unseen writes are not trusted or reconstructed.

#### Scenario: An older writer changes the stable key while a page is active
- **GIVEN** a coordinated page has an authority head and an older release writes valid progress directly to localStorage
- **WHEN** the coordinated page next opens or commits
- **THEN** it durably captures the raw value and candidate before any repair overwrite, keeps the authority head active, and blocks replacement/update cleanup only until newest-head repair commits
- **AND** afterward the candidate remains separately downloadable with a nonblocking notice and no guessed merge

#### Scenario: Failed recovery capture leaves the candidate
- **GIVEN** a differing legacy value is observed and recovery capture or projection repair fails
- **WHEN** the page handles the divergence
- **THEN** it leaves the observed stable candidate untouched where possible and keeps the blocking/unsaved warning until both writes succeed

#### Scenario: Marker text does not prove unchanged bytes
- **GIVEN** an older release preserves a copied coordination marker but changes known or unknown JSON fields
- **WHEN** the coordinated app compares the stable value
- **THEN** the byte/fingerprint mismatch is recorded as a legacy divergence rather than trusted as the copied revision

#### Scenario: Malformed legacy data is recoverable
- **WHEN** an uncoordinated writer stores malformed or unsupported stable data
- **THEN** the app retains raw bytes when storage permits, leaves the last good authority head active, reports automatic reconciliation as unavailable, and keeps in-memory work exportable

### Requirement: Bootstrap without losing the synchronous playable baseline
The app SHALL let `openProgress()` provide the current playable baseline while asynchronous authority bootstrap runs. Bootstrap SHALL never seed an existing authority head from blank or stale data, silently retag queued work to a later replacement generation, or report durable success before the authority basis and commit receipt are known.

#### Scenario: Existing authority wins after synchronous construction
- **GIVEN** `App.svelte` constructs `Game` from a synchronous localStorage read while IndexedDB already contains a newer head
- **WHEN** bootstrap completes
- **THEN** the page adopts or rebases against the authority head, never writes the synchronous stale snapshot over it, and keeps any local-only work marked unsaved until committed

#### Scenario: Replacement races bootstrap
- **GIVEN** a page queues work while bootstrap is pending and another page successfully advances the authority generation by replacement
- **WHEN** the first page becomes authority-ready
- **THEN** its queued work retains its original basis and remains unsaved/recovery-exportable rather than being silently relabeled for the new generation

#### Scenario: Authority storage is unavailable
- **WHEN** IndexedDB cannot be opened or its transaction fails
- **THEN** the learner can continue with in-memory progress and export it, but no stale whole-object localStorage write is used and the work is not reported as durable

### Requirement: Reduce semantic progress events exactly once
The reducer SHALL apply semantic progress events, not merge counters, bounded history, or mastery from stale snapshots. Count note attacks in Ready, playing, and feedback, even without a completed round. Daily events keep their captured local date; current totals and claim eligibility use only events and any migrated totals for that date. Grant the daily reward at most once per date.

#### Scenario: First miss commits even when the learner abandons
- **GIVEN** a page records the first miss of a prompt and then abandons the exercise
- **WHEN** the first-miss event commits
- **THEN** the miss and its daily/scoring evidence are durable even without a terminal round or summary

#### Scenario: A later clear does not duplicate mastery
- **GIVEN** the first miss has committed and the learner later clears the prompt
- **WHEN** the distinct terminal clear event commits, including a retry
- **THEN** the clear is applied once, the earlier miss remains once, and no mastery, XP, totals, or history credit is duplicated

#### Scenario: Daily note attacks do not require a finished round
- **GIVEN** a learner plays at Ready, during a drill they abandon, and during feedback in another drill
- **WHEN** those attacks commit
- **THEN** they each count once toward Daily Keyboard; teaching, summary, and admission attacks do not count

#### Scenario: Late commits do not advance the next day's quests
- **GIVEN** a batch contains yesterday's qualifying note attacks or clears
- **WHEN** it commits after local midnight
- **THEN** the events keep yesterday's date and do not increase today's daily totals or eligibility for today's reward

### Requirement: Persist summaries but keep continuation input transient
Completed exercise summaries SHALL be reduced into the existing bounded exercise history in commit order. Continuation evaluation, held notes, answer objects, and other active round input SHALL remain transient and SHALL NOT be journaled or added to ordinary exports.

#### Scenario: Concurrent summaries retain canonical history semantics
- **GIVEN** two pages finish different exercises from the same base revision
- **WHEN** their summary events commit in either order
- **THEN** each gets one canonical history row numbered in commit order, only the existing latest-ten rows remain, and each row is derived from the canonical head at its commit

#### Scenario: Held notes do not become durable progress
- **GIVEN** a page is evaluating a continuation answer or holding notes while its summary is pending
- **WHEN** it exports or reloads at a safety boundary
- **THEN** the summary/history work follows ordinary pending rules, while held notes and continuation evaluation are absent from the ordinary export and are not replayed

### Requirement: Keep recovery data separate from ordinary progress exports
Coordinated persistence SHALL preserve the ordinary `{exportedAt, application: "Keycraft", progress}` envelope. Raw conflicting versions and recovery receipts SHALL use a separate recovery export.

#### Scenario: Recovery data does not change normal backups
- **GIVEN** an observed legacy candidate or pending recovery record exists
- **WHEN** the learner requests an ordinary export
- **THEN** it retains exactly the existing envelope and current progress shape; the raw/conflicting version is available only through a separate recovery export

### Requirement: Make replacement authoritative with explicit preconditions
`replaceProgress(expectedRevision, replacement)` SHALL check the expected revision, replacement validity, and unresolved observed divergences inside the authority transaction. Before commit, mismatch, conflict, invalid input, or authority failure leaves the old head intact; after commit, projection repair is a warning. Only replacement advances generation, and stale prior-generation batches are handled when encountered.

#### Scenario: A stale or conflicted replacement is refused
- **GIVEN** another page has advanced the revision, or an observed legacy divergence remains unresolved
- **WHEN** a caller requests replacement with its old expected revision
- **THEN** the request fails without changing the canonical head, generation, revision, or projection expectation, and the replacement remains available for explicit retry/export

#### Scenario: A successful replacement lazily invalidates old work
- **GIVEN** the expected revision matches and the replacement is valid with no unresolved divergence
- **WHEN** the authority transaction commits but localStorage projection repair fails
- **THEN** the replacement is the durable active head at a new generation and revision, and repair pending is a warning rather than replacement failure
- **AND** an old-generation batch is rejected and recorded only when later encountered; in-memory work in another page is not eagerly written to recovery

### Requirement: Keep the existing update safety boundary closed
Pending authority work, unsaved in-memory progress, and failed projection repair SHALL retain the existing Play/Ready and offline update/reload protections. An observed divergence blocks only until recovery capture and newest-head repair commit; afterward its separate record and notice are nonblocking. Downloading a backup SHALL NOT by itself unlock automatic reload.

#### Scenario: Pending summary blocks release reload
- **GIVEN** a page is showing a summary whose operation is pending or storage is unavailable
- **WHEN** an update/reload boundary is reached
- **THEN** automatic and manual release reload remain deferred under the existing clean-boundary rules, while the learner can export the work

#### Scenario: A completed download does not clear the guard
- **GIVEN** the learner downloads an ordinary or recovery backup while unsaved or repair-pending work remains
- **WHEN** the download completes
- **THEN** the update boundary remains blocked until the actual persistence conditions are clean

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
