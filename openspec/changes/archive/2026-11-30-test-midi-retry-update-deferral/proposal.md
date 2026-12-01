# Proposal

## Why

Issue [#5](https://github.com/xaviergmail/keycraft/issues/5) needs a production Chromium regression for the learner-initiated **Connect MIDI** retry while a verified PWA update is pending. The existing input unit test proves retry mechanics without update UI, while the earlier production check held an unresolved startup request; it did not prove that the UI retry is the request that blocks reload. No runtime defect is known—this change adds evidence and guards against regressions.

## What Changes

- Add a separately runnable Chromium regression on a disposable loopback `/keycraft/` origin, using real production builds with distinct release IDs that are verified before the update is exercised.
- Pre-document a controlled Web MIDI simulation: reject startup access, activate the real **Connect MIDI** control, and hold only that second request pending; do not claim physical-device coverage.
- Verify the update notice identifies the MIDI setup blocker, automatic reload does not occur, and **Reload to update** is disabled while the learner-initiated request is pending.
- Settle the retry, return to **Ready to play**, and verify the keyboard-accessible manual action becomes enabled, switches exactly once to the stamped successor, and leaves saved progress unchanged.
- Keep this browser regression independent from fast Node input/offline tests and Pages/static-output checks; add a distinct positive case showing an unresolved startup request does not block a safe update.
- Document teardown, request provenance/UI-guard assertions, permission simulation limits, and the fact that the retry interaction itself disarms automatic reload (so lack of reload alone is not proof of the MIDI blocker).

## Capabilities

### New Capabilities

None. This is a test-only change and introduces no user-facing capability.

### Modified Capabilities

The accepted `installable-web-app` and `performance-input` specs establish safe update boundaries and MIDI retry independently, but do not explicitly specify their interaction. This change tests the existing retry/update guard documented in `README.md`, without changing accepted requirements or app behavior. The change metadata keeps `skip_specs: true`; no additional spec delta or gates are needed.

## Impact

Add a pinned `playwright` devDependency, update `package-lock.json`, and document the standalone `npm run test:browser` command. `npm ci` installs the package, not the browser; Chromium is installed explicitly with `npx playwright install chromium` when running this regression. The browser test is outside `npm test` and is not a Pages release gate. It uses a disposable browser context and origin. App behavior, canonical specs, and the Pages workflow stay unchanged.
