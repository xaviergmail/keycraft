# Design

## Context

The current `openProgress()`/`save()` pair reads and replaces the entire JSON value at `keycraft-midi-arcade-v1`. `Game` marks that object dirty from prompt presentation, note attacks, round outcomes, admissions/cooldowns, daily claims, and bounded exercise summaries; `record.ts` and `results.ts` update counters, traces, mastery, badges, and history in place. The existing migration deliberately keeps legacy fields and writes classified mastery separately. The installable-web-app contract also permits an older page to remain active while a newer release is installed, and its reload boundary already blocks active drills and unsaved progress.

The stable key cannot be an exclusive lock: a previous release may write it without knowing this protocol. IndexedDB is therefore the only durable authority. The localStorage value remains a compatibility projection, not a second journal or a compare-and-replace store. There is no server, account, or cross-device service.

## Goals / Non-Goals

**Goals:**

- Make each cooperating page's semantic mutation batches durable, ordered, and exactly once across interleaved saves and reloads.
- Keep `keycraft-midi-arcade-v1` a plain backward-readable projection while protecting the latest coordinated head and observed legacy candidates separately.
- Preserve existing migration, scoring, legacy records, raw history, separate classified mastery evidence, bounded history, and export envelope.
- Distinguish authoritative commits, projection repair warnings, and pending tab-only work without blocking play.
- Provide a serialized expected-revision replacement boundary for a later confirmed backup restore without adding restore UI.

**Non-Goals:**

- No server, account, cross-device sync, generic history-diff service, or replacement for browser-local storage.
- No automatic merge of an uncoordinated snapshot, no reconstruction of writes made before first bootstrap or while no cooperating page observed them, and no atomicity claim across IndexedDB and localStorage.
- No per-operation localStorage journal, Web Locks dependency, field-wise snapshot merge, or change to voice-cache/preferences keys.
- No persistence of continuation answer evaluation, held notes, or other transient round/session input state.

## Decisions

### 1. One IndexedDB authority owns the head

Use one origin-local database, for example `keycraft-midi-arcade-v1-authority-v1`, with namespaced object stores for:

- `head`: one record containing the normalized canonical `Progress`, `generation`, monotonically increasing `revision`, and the exact serialized stable projection bytes plus fingerprint last produced by the authority;
- `sessions`: authority-issued session numbers, active/retired state, contiguous sequence watermarks, and a bounded recent receipt window;
- `recovery`: bounded observed raw legacy candidates, normalized candidates when recognizable, and invalidated or projection-repair records.

The names are implementation details; the important boundary is one origin-local IndexedDB `readwrite` transaction covering the head, session receipt/watermark, and recovery updates. A `commit(batch)` transaction rereads the current head, validates the batch's generation and contiguous session sequence, reduces every semantic operation in the batch against that head, increments `revision` once for the accepted batch, records its operation IDs/digest, and commits all of those records atomically. A duplicate sequence with the same digest is a no-op; a sequence reused with different bytes is rejected. A gap is pending rather than applied out of order.

The operation record is semantic and small: `session`, `sequence`, `generation`, `batchId`, original event times/local dates, and domain payloads. It is never a copied `Progress` object. Ordinary batches never change `generation`; only a successful replacement does. Every accepted authority mutation advances `revision`, including a replacement, so reloads can identify the newest committed head.

Session numbers are issued by the authority, not recycled by a page. A session retains its high-water sequence and is accepted only while active. Retirement compacts its receipt window to a durable watermark and leaves a bounded tombstone/range; later batches from that retired session are rejected, not interpreted as a new session. New pages receive new numbers and cannot automatically reissue an old pending batch under a new identity. Active sessions remain bounded by real open pages, while retired contiguous ranges and recent receipts are compacted.

No semantic operation is written to localStorage. If the authority transaction cannot be opened or committed, the page keeps its current in-memory `Progress` and pending semantic work as tab-only/unsaved; it never writes a stale whole-object snapshot as a fallback. The same tab may retry that pending batch with its original session and sequence when storage returns.

Only a successful authority receipt clears the unsaved/reload blocker; export does not, and no permanent `canSave` latch is introduced.

Keep the injected persistence seam in `tests/storage.test.ts`: use a test authority under Node to exercise migration, commit and refusal behavior. Use the two-page Chromium check to prove actual IndexedDB transaction ordering and projection recovery.

### 2. Bootstrap is asynchronous without replacing the synchronous app baseline

`App.svelte` currently constructs `Game` from synchronous `openProgress()` before mount. That call may continue to normalize the current stable projection for immediate rendering and play, but it is not evidence that the IndexedDB head is loaded.

Authority bootstrap runs asynchronously:

1. If the authority has no head, exactly one bootstrap transaction seeds it from the exact stable bytes observed by that transaction, preserving the existing migration behavior. A blank default or a later stale page snapshot can never seed an existing head.
2. If a head exists, it wins. A stable value that differs is inspected as a possible crash-repair case or an observed legacy candidate before any projection repair.
3. Operations created while bootstrap is pending retain their original authority basis (generation, revision, and projection fingerprint) and operation IDs. They are committed only after that basis is known and semantically rebased on the current head. If a replacement advanced `generation`, the old queue is rejected/retained as unsaved and recovery-exportable; it is never silently retagged to the replacement generation.
4. The page may render and practice locally while bootstrap or IndexedDB access is pending, but save status is not durable until the expected authority basis and transaction receipt are known. The existing Play/Ready and unsaved update boundary remains in force.

Bootstrap does not write a blank or synchronous stale projection over an existing authority head. A projection write is only scheduled from a head read by the authority path.

### 3. Serialize only the newest projection

The authority head stores the exact bytes and fingerprint it expects in `keycraft-midi-arcade-v1`. The stable value may carry an optional coordination marker for diagnostics, but the marker is never trusted as proof of a revision: if the actual stable bytes differ, including because an older release preserved unknown fields while changing known fields, the bytes are a divergence.

Every cooperating projection attempt uses a short IndexedDB `readwrite` transaction that rereads the newest head while the transaction is active. The attempt synchronously writes only that freshly read head's stable JSON, then records the mirrored revision after the write succeeds. Because cooperating projection attempts are serialized by the same origin-local transaction, a delayed completion cannot write a captured older head after a newer one. No Web Lock is needed, and no caller may pass a previously captured `Progress` to `setItem`.

IndexedDB and localStorage cannot commit atomically. If the browser crashes after the authority transaction but before or during the projection, the next cooperating open compares the actual bytes with the head's exact expected bytes and repairs the projection from the head. A localStorage write failure leaves the authoritative head and revision intact and records a repair warning; the same tab may retry from the latest head when storage returns, and only successful projection clears the stale unsaved/reload blocker. It is not an authority rollback or a failed semantic commit.

If a candidate cannot be retained because recovery storage also fails, the raw value stays in memory for the next recovery export and the stable value is not silently discarded.

### 4. Protect only observed legacy divergence

At first bootstrap, the stable value is the only baseline available. The protocol records its exact bytes and does not claim knowledge of writes that happened before a cooperating page created the head.

On each cooperating open, commit, and projection repair, compare the actual stable bytes with the last exact projection bytes:

- An exact expected projection, or an exact older projection known to be left by a crash before repair, is coordinated and may be repaired to the newest head.
- A different, valid progress object without matching exact bytes is a `recognized-legacy` candidate. Store its raw JSON and normalized candidate, retaining its legacy records/history, but do not guess which counters, bounded rows, timestamps, or mastery entries are new.
- Malformed, unsupported, or marker-inconsistent data is an `irreconcilable` candidate. Retain raw bytes when possible and report that automatic reconciliation is unavailable.

The latest good authority head stays active. Recovery capture is a durable write that must commit before any repair can overwrite the differing stable bytes. Until both capture and newest-head projection repair succeed, replacement and a clean update boundary remain blocked; if either write fails, leave the observed candidate untouched where possible and keep the blocking/unsaved warning.

After both succeed, retain the recovery record as a separate download and report the divergence nonblockingly; do not merge it or add conflict-resolution UI. The protection boundary is only the last good coordinated head plus divergences actually observed after bootstrap, not unseen writes or cross-store atomicity. An older release can change localStorage but cannot change IndexedDB.

### 5. Reduce semantic events, not snapshots

The reducer accepts these operation kinds:

- `presentation`: prompt/lesson/item identity, presentation and explanation timestamps, focus changes, and guided-explained identity. Timestamp evidence uses monotonic-max semantics.
- `admission` and `cooldown`: the exact lesson/action and local event time. The reducer rechecks eligibility against the canonical course; accepting an already admitted lesson is a no-op and declining retains the existing maximum ten-minute cooldown.
- `note-attack`: one attack in `ready`, `playing`, or `feedback`, carrying an event ID, time, and local date. Keep the existing exclusions for `teaching`, `summary`, and `advance`. Eligible attacks count even without a prompt or a terminal round.
- `round-outcome`: a unique attempt ID and prompt identity. The first `miss` is submitted immediately, including when the learner abandons the exercise. A later terminal clear/assisted result has a distinct event ID and is reduced once; it does not replay or duplicate the earlier mastery evidence. Authorized point/XP deltas are carried in the event because combo state is tab-local.
- `exercise-summary`: the completed exercise's existing label, scope, score, and tested lesson IDs. The reducer appends the existing history snapshot from canonical state, assigns commit order, and retains the latest ten rows. It does not persist continuation evaluation, held notes, or answer objects.
- `daily-claim`: a claim ID and the local date at which the learner claimed. Check the existing round, note, and harmony thresholds and the claim flag for that date only. Grant the reward once per date.

Badge maintenance, date refresh, and daily counters are idempotent canonical derivations. Today's panel and claims use only events and any migrated totals for today's local date; late commits never move an event to a different day. The reducer never imports counters, achievements, traces, history, or mastery arrays from a stale page snapshot; legacy boolean history and new classified mastery remain separate.

### 6. Define durable, tab-only, export, and reload states

An operation is authoritative only after its IndexedDB transaction commits. A pending batch, a batch rejected because its basis was replaced, and any in-memory mutation made while authority access is unavailable are tab-only/unsaved. They remain playable and exportable from the page's in-memory progress, but are not promised after reload.

The ordinary export remains exactly `{exportedAt, application: "Keycraft", progress}` and keeps the existing file/date behavior. It does not grow a `recovery` member. A raw legacy candidate, conflict metadata, or pending-operation receipt is written by a separate recovery-export path/file so a normal backup remains readable by existing releases. Transient held notes and continuation evaluation are excluded as before.

Existing persistence/status and export affordances may report pending, unavailable, conflict, or projection-repair states; this change does not add unused UI or a restore control. An observed divergence blocks the clean update boundary only until recovery capture and newest-head projection repair both commit.

Then its recovery download and notice are nonblocking; pending/unsaved work and failed repair still retain the existing guard, but the same tab may retry and clears it only after storage actually recovers. Downloading any backup never clears it, and no permanent `canSave` latch is used.

### 7. Compare-and-replace is one authoritative transaction

`replaceProgress(expectedRevision, replacement)` enters the same IndexedDB authority boundary and rereads the head inside its `readwrite` transaction. It validates/migrates the replacement, checks the expected revision and absence of an unresolved observed legacy divergence, and then writes the replacement head, increments `generation` and `revision`, and marks earlier-generation sessions unable to apply.

Replacement invalidation is lazy: the authority records an invalidated prior-generation batch only when that batch is later encountered. It cannot eagerly write another page's in-memory work to recovery. Those pages keep their work tab-only and exportable.

Before the transaction commits, a revision mismatch, invalid replacement, unresolved divergence, or authority read/write failure leaves the old head and projection expectation unchanged. After it commits, the replacement is authoritative even if localStorage repair needs retry; that warning is not a replacement failure and never rolls the head back. This internal boundary is not connected to restore UI in this change.

### 8. Rejected alternatives and migration

- Full-snapshot last-writer-wins is the existing failure and loses distinct outcomes.
- Field-wise addition/union double-counts XP and daily claims, duplicates bounded history, and invents mastery ordering.
- A copied stable-key revision marker, lock, BroadcastChannel, or storage event cannot prove that unknown legacy bytes were not changed.
- A separate localStorage journal is neither durable against old writers nor safe across delayed completions; IndexedDB receipt/watermark state is the authority instead.

Migration is additive: first bootstrap reads the existing stable key without deleting legacy fields or voice keys; new semantic batches update the authority and project the unchanged root progress shape; old releases remain playable through that projection. Returning to a cooperating release repairs a projection crash and reports observed conflicts rather than guessing. Unit and browser regressions cover migration/mastery retention, both commit orders, first-miss abandonment and later clear, note attacks, duplicate claims, bounded sessions, authority/projection failures, observed legacy writes, compare-and-replace, and the update gate.
