# installable-web-app Specification

## Purpose

Run KeyCraft as an installable, offline-capable static web app on the existing hosts without requiring a model download, sign-in, or a server API to practice.

## Requirements

### Requirement: Install within the actual site path
The rebuilt app SHALL provide an installable web manifest with the KeyCraft identity, appropriate icons, standalone launch behavior, and a start URL inside the deployment path. Its offline control scope and app-owned caches SHALL be limited to that site. Browsers that do not offer installation SHALL still be able to use the normal page.

#### Scenario: Install the project site from Pages
- **WHEN** a supported browser visits the HTTPS app under `/keycraft/` and the learner installs it
- **THEN** opening the installed app launches that same practice app under `/keycraft/`, reads the same origin's progress, and does not take control of unrelated sites or apps

### Requirement: Keep core practice available offline
After the learner has loaded a complete release online and its offline assets are ready, the app SHALL reload and launch offline with the full catalog, all available input routes, practice and Arcade, local scoring, history, and export. The core offline install SHALL NOT depend on fetching Kokoro's runtime, model, or voices at first launch.

#### Scenario: Play and save offline after initial setup
- **GIVEN** the app reports its required offline assets are ready
- **WHEN** the learner goes offline and reloads from the standalone icon or site URL
- **THEN** they can finish a drill, replay the summary, save and export results, and continue using supported local inputs
- **AND** reuse cached clips if possible; missing clips use available browser speech or text without blocking play or downloading a model while offline

#### Scenario: First visit cannot load offline
- **WHEN** no complete release has been saved on the device and the site cannot be reached
- **THEN** do not claim offline readiness or a migrated save; on a subsequent successful load provide the normal path to offline setup

### Requirement: Switch generations only after a complete update
The app SHALL never mix partial build asset generations. Make a complete update available at a safe boundary rather than force-reloading an active drill, teaching dialog, or summary. Retain a usable release through a failed update and preserve browser-local progress, including valid voice clips.

#### Scenario: Update during a progression
- **WHEN** a new release becomes available while a chord progression is being played
- **THEN** the old round remains playable to completion without a reload; the update waits for a clean launch, a clean return to Ready to play, or an explicit safe update action
- **AND** the same deferral applies during teaching, feedback between rounds, results and their playable continuation, and the next-lesson decision

#### Scenario: Update with another exercise open
- **GIVEN** a second tab is still running a drill from the prior release
- **WHEN** the learner opens the verified update in a different tab
- **THEN** keep the older drill and its assets usable until that client reaches its own safe update boundary
- **AND** the older tab can switch at its own boundary even if the other tab has already activated the release

#### Scenario: Failed update leaves the old release usable
- **GIVEN** a complete release is cached
- **WHEN** an update download fails or returns mismatched release assets
- **THEN** the app neither offers nor loads that incomplete release, and the previous working release remains usable offline
- **AND** saves and voice storage are not wiped

### Requirement: Apply verified updates at clean practice boundaries
KeyCraft SHALL check for updates without delaying cached startup or practice. Each tab SHALL automatically reload at most once per loaded and target release pair, only for a verified successor of the loaded release while visible, at an untouched Ready to play launch or an explicit return to Ready to play, without interrupting activity or discarding state. It SHALL recheck eligibility before requesting activation and again before reloading.

#### Scenario: An untouched launch picks up a complete release
- **GIVEN** the device has an older complete release and a replacement is verified before the learner interacts
- **WHEN** the learner launches KeyCraft in the foreground at Ready to play
- **THEN** the cached app is available without waiting for the network and the tab switches to the verified release without an update click
- **AND** first-time offline setup or finding the release already displayed does not trigger a reload

#### Scenario: A deliberate return to Ready can apply an update
- **GIVEN** a verified release is ready and the tab holds no setup changes, unsaved progress, or ongoing voice-catalog preparation
- **WHEN** the learner uses Stop practice, End drill, or Back to ready and does not begin another interaction
- **THEN** that tab switches once without another click

#### Scenario: Ready does not mean it is safe to reload
- **WHEN** a verified release is available while the learner is browsing or using the Ready screen, has transient drill settings or unsaved progress, or is preparing the voice catalog
- **THEN** the app stays on the loaded release instead of resetting settings, losing progress, or interrupting preparation
- **AND** inactivity itself does not authorize a reload

#### Scenario: Practice starts during activation
- **GIVEN** automatic activation was requested at a clean boundary
- **WHEN** the learner starts a drill or resumes interaction before the tab would reload
- **THEN** the tab stays on the loaded app with the update still available, even if the replacement has already activated

#### Scenario: A network load is ahead of the registered worker
- **GIVEN** the loaded page is newer than the active or waiting worker, as can happen when a navigation bypasses the service worker
- **WHEN** the app checks for updates
- **THEN** it neither reloads into that older release nor offers it as an update

### Requirement: Make deferred updates reachable
When a verified successor of the loaded release cannot be applied automatically, KeyCraft SHALL show a nonblocking update notice near the practice routes and offer a keyboard-accessible Reload to update action from Ready to play. The notice SHALL explain when the action must wait and SHALL not move focus or interrupt practice.

#### Scenario: The learner explicitly reloads at Ready
- **GIVEN** automatic reload was deferred and the learner has returned to Ready to play
- **WHEN** the learner activates Reload to update by keyboard or pointer
- **THEN** that tab loads the verified release without clearing saved progress or cached voice clips
