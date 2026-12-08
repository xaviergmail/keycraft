# Spec Delta

## MODIFIED Requirements

### Requirement: Keep core practice available offline
After the learner has loaded a complete release online and its offline assets are ready, the app SHALL reload and launch offline with the full catalog, all available input routes, practice and Arcade, local scoring, history, and export. Core offline installation SHALL NOT require or download prerecorded clips; their index can be part of the release metadata. Voice download status is separate from offline practice readiness.

#### Scenario: Play and save offline after initial setup
- **GIVEN** the app reports its required offline assets are ready
- **WHEN** the learner goes offline and reloads from the standalone icon or site URL
- **THEN** they can finish a drill, replay the summary, save and export results, and continue using supported local inputs
- **AND** matching downloaded recordings can play without a request; missing clips use available browser speech or text without blocking play

#### Scenario: Install without downloading narration
- **WHEN** the service worker prepares a release on a fresh device
- **THEN** it can report core offline readiness without fetching an Opus clip, installing a synthesizer, or downloading voice model data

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

#### Scenario: Narration catalog changes while an older drill is open
- **WHEN** another tab activates a release with a different narration catalog
- **THEN** the older tab keeps its own index and matching cached clips, and neither tab plays an incompatible clip
- **AND** an older optional clip that was never saved and is no longer served uses normal speech or text fallback without affecting either drill

#### Scenario: Failed update leaves the old release usable
- **GIVEN** a complete release is cached
- **WHEN** an update download fails or returns mismatched release assets
- **THEN** the app neither offers nor loads that incomplete release, and the previous working release remains usable offline
- **AND** saves and voice storage are not wiped
