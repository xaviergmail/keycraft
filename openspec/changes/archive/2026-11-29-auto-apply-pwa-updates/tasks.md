# Tasks

## 1. Verified release identity

- [x] 1.1 Stamp the worker's release ID into the production HTML in `tools/pwa.mjs`, without changing the stable registration URL, scope, or cache-first shell. Extend `tools/verify-site.mjs` and `tests/release.test.ts` to verify the final HTML digest and reject mismatched release IDs even when the file digests match. Verify an HTML-only change produces both a new release ID and a new digest matching the emitted HTML.
- [x] 1.2 Let the app identify the verified release from the specific waiting or active worker. Keep activation compatible with the existing updater, and preserve scoped cache cleanup and older hashed-asset lookup. Verify the previous production client can still adopt a new complete release via its existing Reload to update action.

## 2. Tab-local update lifecycle

- [x] 2.1 In `src/offline.ts`, discover verified successors to the loaded release without delaying startup. Coalesce and throttle foreground checks. Cover first install, same release, an install notification arriving before the worker is waiting, and a known successor activated by another tab. Verify an unstamped page never auto-reloads and a newer network-loaded page neither offers nor reloads into an older active or waiting release.
- [x] 2.2 Share the activation and navigation path between automatic and manual updates. Recheck the selected generation and tab eligibility before activation and reload. Test duplicate notifications, a replaced candidate, practice starting while activation is in flight, and a reload that still serves the old release. If the tab cannot record a reload attempt across navigation, keep manual update available rather than auto-reloading.

## 3. Practice boundaries and update action

- [x] 3.1 In `src/App.svelte`, arm automatic reload on an untouched foreground launch or a deliberate Stop practice, End drill, or Back to ready transition. Verify starting or resuming interaction cancels eligibility, settings or octave changes and held notes prevent auto-reload, and unsaved progress or voice warming cannot be interrupted. Returning through a settings change or merely waiting at Ready must not rearm it.
- [x] 3.2 Place one nonblocking update notice and keyboard-accessible Reload to update action beside the practice routes. Preserve the Offline practice panel's readiness status and document deferral, manual reload, and the one-update transition for existing users in `README.md`. Verify the notice does not move focus or interrupt a drill, and the manual action can adopt the verified release when safe.

## 4. Integrated release verification

- [x] 4.1 Run `npm run check`, the focused release and update tests, `npm run build`, and `node tools/verify-site.mjs dist`. Serve successive production builds at a disposable `/keycraft/` origin. In Chromium, confirm a clean tab switches once without a click while another tab continues its drill on the old build, then switches on its own clean return to Ready. Verify retained progress and a cached voice clip survive the switch.
- [x] 4.2 In the same browser exercise, verify manual deferral with changed setup or active voice preparation and verify an incomplete or mixed release is never offered. Take the browser offline and confirm the previous complete release can still reload, play, save, and export. Do not push or deploy as part of these checks.

## Workflow follow-up

- Sync the `installable-web-app` baseline from `rebuild-keycraft-pwa` before syncing or archiving this follow-up. Preserve the baseline installation and offline practice requirements when merging this update delta.
