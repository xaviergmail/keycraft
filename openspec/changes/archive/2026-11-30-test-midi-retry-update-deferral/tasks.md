# Tasks

## 1. Browser harness and verified release fixtures

- [x] 1.1 Add `tests/browser/midi-update-deferral.test.mjs` using Playwright's `chromium` driver and pin `playwright` as a devDependency in `package.json` and `package-lock.json`. Add `npm run test:browser` for `node --test tests/browser/midi-update-deferral.test.mjs` and document explicit `npx playwright install chromium` setup. Verify `npm ci` does not fetch a browser, the test is outside `npm test` and the Pages gate, and it runs independently in an ephemeral profile.
- [x] 1.2 Build release A and release B directly from the current source with Vite's `build({ build: { outDir }, plugins: [...] })` into distinct temporary `outDir` directories. Use the inert `transformIndexHtml` marker callback demonstrated by `tests/release.test.ts`; do not create separate full source copies or hand-edit generated output. Run `node tools/verify-site.mjs` on each output and verify each HTML stamp and worker version is a matching 16-hex release ID and the two IDs differ.
- [x] 1.3 Implement the disposable loopback server under `/keycraft/`, with an atomic A→B asset switch, no-cache handling for `index.html`/`sw.js`, and cleanup of server, context, workers, and temporary directories; verify the initial page is served by A and a real `registration.update()` after the switch can install verified B.

## 2. Learner-initiated MIDI retry regression

- [x] 2.1 Add pre-navigation Web MIDI simulation that records every `{sysex: false}` request, has the test initializer reject startup access, and creates exactly one pending second request only after the rendered **Connect MIDI** button is activated; `input.ts` handles the startup rejection but does not itself reject permission. Resolve the second request with an empty MIDI access object; verify the first call is settled rejected, the second is pending, and no synthetic UI or production hook is used.
- [x] 2.2 Seed `keycraft-midi-arcade-v1` exactly once with a valid representative progress fixture before the first A app load (without a later missing-key fallback), capture A's serialized and visible evidence, drive the real A page to Ready, publish B only after the second request is pending, and trigger the real service-worker update path; verify the successor is identified by its verified release ID and the main frame does not navigate before the retry settles.
- [x] 2.3 Assert the pending-retry proof rather than relying on no reload: verify the update notice contains `Wait for MIDI setup to finish.`, **Reload to update** is disabled, the request provenance shows the learner retry is the only pending call, and the test records that the **Connect MIDI** interaction itself disarmed automatic reload.
- [x] 2.4 Resolve only the second request, wait for MIDI status to leave `connecting` and the page to be Ready, focus the now-enabled **Reload to update** control, and press Enter; verify exactly one additional main-frame navigation, the B HTML stamp and active worker release agree, and the saved progress (serialized value and visible evidence) is unchanged without reseeding or writing the key on B.

## 3. Startup control case and limitation documentation

- [x] 3.1 Add a fresh-context control scenario whose startup Web MIDI request remains pending without any **Connect MIDI** interaction; after A reaches the untouched Ready boundary and verified B is published, verify there is no MIDI setup blocker and exactly one automatic main-frame reload/navigation into B, with the B stamp and active worker release agreeing. Fail if the scenario only observes an enabled manual button, and do not activate the manual action.
- [x] 3.2 Document the browser command, disposable-origin/profile teardown, simulated permission/input boundary, and absence of physical-device coverage in the test harness/reporting documentation; verify a run explicitly reports simulated startup rejection plus learner retry and does not claim native permission or hardware validation.

## 4. Integration verification
- [x] 4.1 Run `npm run test:browser`; the browser harness must build and verify both temporary releases itself and confirm both the retry and startup control scenarios pass with distinct release IDs, no duplicate reload, and preserved progress. Verify the test leaves no harness-owned server, context, worker, or temporary build artifacts behind.
- [x] 4.2 Run the focused existing regression checks with `node --test tests/input.test.ts tests/offline.test.ts tests/release.test.ts`; verify no app source, canonical spec, Pages workflow, or production release behavior was changed by this test-only work. Do not add a redundant full-suite run or deploy to production.

Verified under Node 24: both Chromium scenarios and all 23 focused Node tests passed. `npm ci` did not download a browser. Chromium used simulated Web MIDI requests and disposable contexts; native prompts and hardware were not tested.
