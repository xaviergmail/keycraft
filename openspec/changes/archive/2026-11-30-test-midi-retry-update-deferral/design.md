# Design

## Context

See `proposal.md` for the motivation. The production path already exposes the relevant boundaries: `App.svelte` distinguishes `midiSetupRequested && midi.connecting` from the startup request, while `input.ts` handles the rejected startup `requestMIDIAccess()` promise and permits a later explicit retry; it does not itself reject permission. `offline.ts` discovers and verifies a successor from the active/waiting worker and gates both automatic and manual transitions through the app boundary. Existing `tests/input.test.ts` and `tests/offline.test.ts` exercise those pieces independently; there is no browser harness that observes them together.

The check must run against the built PWA, not a Vite development server, because the worker, release stamp, cache, and update notice are part of the behavior under test. The served origin is a disposable loopback host with the deployment path `/keycraft/`; every browser run uses a fresh temporary context.

## Goals / Non-Goals

**Goals:**

- Make the issue's three acceptance checks one repeatable Playwright Chromium scenario plus a distinct startup-request control scenario.
- Use two real Vite `build()` outputs in temporary `outDir` directories, verify each with `node tools/verify-site.mjs`, and assert their generated 16-hex release IDs differ before starting the browser flow.
- Exercise the actual **Connect MIDI** button, hold only its second request, and prove the update blocker through request provenance and the rendered UI guard rather than inferring it from a missing reload.
- Verify the waiting successor remains available, the manual action is disabled only while the learner retry is pending, and a keyboard activation at Ready reloads exactly once into the successor without changing saved progress.
- Keep this regression independently runnable as `npm run test:browser`, separate from the focused Node checks and Pages/static-output checks, with deterministic teardown.

**Non-Goals:**

- No application behavior, canonical spec, Pages workflow, release algorithm, or live deployment changes.
- No claim that Chromium's native MIDI permission prompt or a physical MIDI device is covered.
- No writes to an existing browser profile, external origin, or production Pages site.
- No replacement for the fast `tests/input.test.ts` and `tests/offline.test.ts` coverage.

## Decisions

### 1. Use a dedicated Chromium runner with an ephemeral context
Add `tests/browser/midi-update-deferral.test.mjs` using Playwright's `chromium` driver from the `playwright` package, and expose exactly `npm run test:browser` as `node --test tests/browser/midi-update-deferral.test.mjs`; document `npx playwright install chromium` as the browser setup. Leave the existing `npm test`, `npm run check`, `npm run build`, and Pages verifier commands unchanged.
Launch `chromium` headless with a fresh `browser.newContext()` (no `storageState`, persistent context, or caller-supplied profile). A fresh context gives service workers, storage, and permissions a known starting point and makes teardown a context close plus temporary-directory cleanup.
Playwright supplies reliable role-based clicks, keyboard focus/Enter, navigation counting, and worker-aware waits; use those primitives rather than raw CDP. Teardown closes the page/context and removes only harness-owned temporary directories.

### 2. Build two verified release fixtures instead of faking worker metadata

The harness creates one temporary root with separate A and B `outDir` directories and calls Vite's `build({ build: { outDir }, plugins: [...] })` against the existing source for each variant. Its inert test-only `transformIndexHtml` callback replaces the closing `</title>` with ` ${marker}</title>`, matching the pattern in `tests/release.test.ts`; it changes only the emitted shell digest, does not copy the source tree, and never hand-edits generated metadata. For each `outDir`, run `node tools/verify-site.mjs <outDir>`, parse the single HTML `keycraft-release` stamp and the worker's reported version, and require that A and B are valid, internally consistent, and unequal before serving either artifact.

A small loopback HTTP server serves the A directory first and atomically switches all `/keycraft/` asset requests to B. It sends no-cache headers for `index.html` and `sw.js`, keeps the scope and stable worker URL unchanged, and serves the immutable hashed assets from the selected directory. The test calls the real registration update path after switching; it does not fake `ServiceWorkerRegistration`, worker messages, or cache state.

### 3. Simulate Web MIDI at the page boundary, while driving the real UI

Before the first A navigation, install a narrowly scoped test initializer that replaces `navigator.requestMIDIAccess` with a controllable function and records each call's `{sysex: false}` option and settlement state. The initializer—not `input.ts`—rejects the first call to model startup denial; `input.ts` only handles that rejected promise and does not itself reject permission. The second call is created only after the test clicks the rendered **Connect MIDI** button and remains pending until the test explicitly resolves it with a minimal empty MIDI access object. The initializer is test instrumentation, not a production fallback; no synthetic button or app state is inserted.

The retry case must assert all of the following while B is installing/verified: exactly one rejected startup call, exactly one pending learner retry, the update notice contains `Wait for MIDI setup to finish.`, the rendered **Reload to update** button is disabled, and the page has not navigated. After resolving only the second promise, wait for the MIDI status to leave `connecting`, confirm the blocker disappears, focus the enabled manual button, and activate it with Enter. Count main-frame navigations and require exactly one additional navigation, then require the B stamp and active worker release to agree.
The test must explicitly record that clicking **Connect MIDI** itself invokes the update interaction guard and disarms automatic reload. Therefore the no-navigation observation is only a supporting check; request provenance plus the blocker text and disabled state are the proof that this is the learner-retry guard.
The control scenario uses a fresh context where the startup request remains pending and no **Connect MIDI** interaction occurs. After A reaches untouched Ready and B is published and verified, require no MIDI setup blocker and exactly one automatic main-frame reload/navigation into B, with the B stamp and active worker release agreeing. Do not accept a result that merely exposes an enabled manual button, and do not manually activate the control scenario's action.

### 4. Seed and compare same-origin progress around the switch

Before the first A app navigation, use a one-shot same-origin pre-navigation initializer to write `keycraft-midi-arcade-v1` with a valid representative saved-progress fixture and record `seedCount === 1`; it must not be a missing-key fallback that can refill data after deletion. Capture the serialized value plus visible Ready/progress evidence from A, and never write or reseed the key after that initialization. After the keyboard-triggered switch, read the same key and relevant visible evidence from B without any reseed. Require semantic equality (and byte equality when the app has not legitimately rewritten the value), proving that the update only replaces the release and does not clear progress. The fixture contains no device data, voice blobs, or transient held notes.

### 5. Wait on observable milestones and isolate teardown

Use explicit waits for A readiness, the second request's pending state, B worker verification/update notice, the blocker text, request settlement, Ready/manual-button enabled state, and the B stamp. Navigation counts and a short postcondition poll catch duplicate reloads without relying on arbitrary long sleeps. On every failure, close the page/context, stop the loopback server, unregister/abandon workers through context disposal, and remove only harness-owned temporary directories.

## Risks / Trade-offs

- **[Risk]** Service-worker install and activation timing varies across Chromium versions. **Mitigation:** wait for worker states and verified release responses, invoke `registration.update()` only after the server switch, and assert candidate/stamp identity rather than timing.
- **[Risk]** A test click can disarm automatic reload independently of MIDI state. **Mitigation:** assert the recorded call sequence, pending second promise, exact blocker text, and disabled control; retain the separate pending-startup positive case. Never treat "no reload" by itself as proof.
- **[Risk]** Page-level Web MIDI replacement bypasses the browser permission UI and hardware enumeration. **Mitigation:** state the limitation in the test output and plan; cover only the app's request provenance/update guard here, while retaining unit coverage for lifecycle details. Do not advertise hardware coverage.
- **[Risk]** Temporary output metadata could accidentally alter a release's behavior or fail site validation. **Mitigation:** inject only the inert HTML marker through Vite's `transformIndexHtml` in disposable `outDir` directories, run the existing verifier on both outputs, and compare release IDs before serving either artifact.
- **[Risk]** A stale service worker or browser profile could make a passing run non-reproducible. **Mitigation:** use an ephemeral context and loopback port, serve under `/keycraft/`, close the context on every path, and reject configured persistent profiles.

## Migration Plan

This is test-only. Add the Playwright Chromium runner/dependency and `test:browser` command, document its separate command and simulation limitation, and run it against temporary production fixtures. Existing Node/Pages commands keep their current behavior; the browser harness builds and verifies only its two temporary releases, and no redundant full-suite run or production deployment is part of this plan. No deployment or data migration is needed. Rollback removes the browser harness/configuration; the application, Pages artifact, and existing fast checks remain unchanged.
