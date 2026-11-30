# Design

## Context

`tools/pwa.mjs` verifies a complete asset set before installing a generation and serves navigations from that generation's cache. `src/offline.ts` detects a waiting update, but only the button in the Offline practice panel requests activation and reloads the page. `src/App.svelte` knows the game phase and owns transient settings, input and voice state; the worker cannot tell whether reloading a tab would discard user work. See [proposal.md](proposal.md) for the motivation and the [delta](specs/installable-web-app/spec.md) for the behavior contract.

## Goals / Non-Goals

**Goals:** Reuse the existing verified worker and provide one safe update path for launch, return to Ready and explicit reload. Preserve the cached launch and older tabs' ability to finish their exercises.

**Non-goals:** Network-first navigation, runtime asset downloads before play, an inactivity timer, a new settings store, concurrent-save reconciliation, or changes to the deploy workflow and cache lifetime policy.

## Decisions

### 1. Identify the loaded page separately from the active worker

Reuse the worker's build ID and stamp it into the generated HTML, so the tab can compare the page it actually loaded with the candidate worker. Neither the stable `sw.js` URL nor the active worker's ID identifies the loaded page.

In the Vite plugin, derive the ID from the worker template and the pre-stamp asset manifest, including `index.html`, so an HTML-only edit changes the release ID. Stamp the ID into the emitted HTML before computing its final precache digest. This order avoids a circular hash and verifies the bytes actually served. Without a page ID, do not auto-reload or infer it from the worker. Development remains usable without a stamp or worker.

Keep registration and activation messages compatible with older clients. Query the specific waiting or active worker for its ID; an install notification is a hint to inspect the registration, not proof of a completed install. A worker running the page's own release is not an update.

Anchor the tab to a verified active generation whose ID matched the loaded page. Accept an installed waiting replacement of that known generation. If another tab activates it, carry the candidate forward by worker identity; also accept a verified replacement observed taking over a known generation in the same scope. Never order content hashes or nominate an unmatched active or waiting worker at startup without evidence it supersedes the loaded page. A newer network-loaded page must not be sent back to an older cached shell.

### 2. Make apply eligibility a tab-local decision

`src/offline.ts` owns candidate discovery, activation and the final reload. The normal navigation check and a coalesced, throttled background check on foreground return detect releases without blocking startup or input. Reuse the existing visibility lifecycle rather than polling. The app supplies the safety decision; the offline layer does not infer drill state from the DOM.

`src/App.svelte` arms automatic application only for an untouched launch or an intentional stop/back-to-ready route. Require a visible `ready` view. Starting any practice, interacting with the keyboard or catalog, or beginning setup invalidates that boundary; merely idling, changing mode (which also stops a drill), or completing a background job does not create a new one. Gate on the actual transient state too: changed mode/run type/key/difficulty or register, held input, unsaved progress when storage fails, or voice-catalog preparation. Use the app's existing state and initial settings, not a duplicate set of defaults or a new preference store.

Use one activation/reload path for automatic and explicit updates. Check that the candidate and boundary are still current before requesting activation and again before navigation. If activation finishes after the learner has started playing or resumed setup, leave that page in place and keep the notice available. Record a scope-local, tab-session attempt for the loaded/target build pair so a failed refresh or repeated signal cannot create a reload loop. Leave manual reload available if an automatic attempt cannot safely be made.

### 3. Keep the manual action visible without disturbing other tabs

Put one update notice/action near the existing practice routes instead of requiring a visit to the Offline practice panel. Use existing theme controls and status semantics. Preserve the panel's offline readiness message, explain deferral while busy, and keep Reload to update available by mouse and keyboard from Ready. Do not steal focus, block input, or change a drill merely to display the notice.

Activation can change the controller in another tab even though its page is still running the old build. Never reload every page on `controllerchange`. Keep the existing older hashed-asset lookup and defer old-cache removal while scoped clients may still need those assets. Each page switches only at its own boundary. Same-origin progress keys, voice storage, and data compatibility remain unchanged; releases that cannot safely share saves with older open clients must not use this policy to bypass migration coordination.

## Risks / Trade-offs

- **Slow or incomplete release** → Show the cached app immediately. Do not offer or activate a generation that fails verification; keep offline practice usable. A complete update arriving after interaction waits rather than forcing the first visit to be on the latest build.
- **Transient setup loss or reload loop** → Recheck real app state after activation and suppress duplicate automatic navigation for the same target per tab. Do not use a timer as a proxy for safety.
- **Force-reloading other tabs** → Separate worker activation from page navigation. Verify with two live tabs, not only a worker unit test.

## Migration Plan

GitHub Pages and ChatGPT Sites use the same production `dist/` build, but adopt updates independently per origin and service-worker scope. For one-time adoption by older clients, use Offline practice → Reload to update while Ready, or close all pages and installed windows controlled by the old worker and reopen after the verified waiting worker takes over. Refreshing or closing only one tab may leave the old worker in control. No cache or storage reset is needed. Roll back by serving another complete release through the same worker lifecycle. Before syncing or archiving this delta, sync the `installable-web-app` baseline from `rebuild-keycraft-pwa`; this proposal does not move or alter that change.
