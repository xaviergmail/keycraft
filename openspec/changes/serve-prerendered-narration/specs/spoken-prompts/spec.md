# Spec Delta

## ADDED Requirements

### Requirement: Play prerecorded narration with deadline fallback
Spoken prompts SHALL default to on when an engine exists unless a saved preference disables them. Prefer the published recording when supported. Allow at most 100 ms to obtain a matching clip from cache or the network before falling back to browser speech. Never perform speech synthesis in the app aside from built-in browser speech. A clip that arrives after fallback starts SHALL NOT interrupt or repeat it.

#### Scenario: Play a matching clip when it is ready
- **GIVEN** prerecorded voice is selected and the current clip is cached or a verified download completes by the playback deadline
- **WHEN** the learner reaches or replays the prompt
- **THEN** play the matching recording without a model download or synthesis worker

#### Scenario: Cold, missing, or slow recording
- **WHEN** lookup or download cannot supply a matching clip by the deadline
- **THEN** start browser speech if available, without waiting longer for media
- **AND** a valid late download can serve a later replay but neither interrupts the fallback nor speaks for a later prompt

#### Scenario: Recover from a broken cached clip
- **WHEN** a matching clip fails to play for a reason other than missing user activation
- **THEN** stop using that broken entry, release its playback clock hold, and try browser speech for the same active prompt once if available
- **AND** ignore subsequent callbacks from the failed clip

#### Scenario: Neither engine can start
- **WHEN** the recording is unavailable or unsupported and browser speech is missing or fails, or autoplay requires activation
- **THEN** keep the written prompt playable and give actionable voice status; offer Replay after a user gesture or when audio becomes ready, without blocking input or retrying playback in a loop

### Requirement: Download recordings in the background
Fetch only known same-site static clips without sending learner input or progress. Deduplicate pending downloads and prioritize current and predictable next prompts over bulk work. Offer an opt-in download of the reachable catalog for offline use, with size and saved-clip progress. Failed downloads and unavailable storage SHALL not halt practice or other narration.

#### Scenario: Warm upcoming stages without picking the next drill early
- **WHEN** the current round is partway through a progression or a next prompt is predictable
- **THEN** the app can fetch or reuse its clip without committing a future score target; only the actual active text can play when it is shown

#### Scenario: Download the catalog for offline use
- **WHEN** the learner explicitly starts the download after seeing its size
- **THEN** skip matching stored clips and report progress based on clips saved on this device, without autoplaying audio
- **AND** a failed clip does not stop later clips; an incomplete download is reported and a subsequent download fetches only missing clips

#### Scenario: Catalog download does not monopolize prompt audio
- **WHEN** an active or next-stage clip is requested during a catalog download
- **THEN** it can be fetched without waiting for unrelated catalog downloads to finish, and overlapping requests for the same clip share one download

#### Scenario: Storage is unavailable
- **WHEN** a valid recording arrives but cannot be saved
- **THEN** the tab can still use it for playback or replay, but the app does not count it as saved offline

### Requirement: Cache recordings by compatible rendering
Store recordings on the current origin in the existing `keycraft-prompt-audio` IndexedDB `clips` store. Key them by exact prompt text and compatible rendering identity, independently of the app release. Changed voice, spoken rendering, synthesis settings, or codec SHALL NOT reuse an incompatible recording. Preserve legacy Kokoro entries without reusing them as prerecorded speech.

#### Scenario: Reuse compatible recordings across reload or update
- **WHEN** the current release asks for a prompt with a compatible saved recording
- **THEN** play it without downloading the clip again, even if the app release ID changed

#### Scenario: Keep incompatible voices separate
- **WHEN** a prompt's rendering changes or the only saved entry is a legacy Kokoro WAV
- **THEN** fetch the newly indexed recording or use fallback; do not play or relabel the incompatible entry
- **AND** do not delete entries still usable by an older client

#### Scenario: Reject invalid network audio
- **WHEN** a clip request returns a failed, redirected, empty, or mismatched response
- **THEN** do not play or persist it as the requested clip; keep the same browser-speech or text fallback

## MODIFIED Requirements

### Requirement: Persist voice preferences and guard playback lifecycle
Offer spoken prompts on/off, explicit Browser voice or prerecorded voice when supported, and Replay. Save preferences independently of progress. Leaving a stage, replacing a run, muting, or changing engine SHALL cancel or invalidate old playback. Hold the response clock only for actual narration, not cache or network work; release it on completion, error, or a bounded watchdog.

#### Scenario: Change prompt during speech
- **WHEN** a learner skips or changes drill before lookup, download, or audio ends
- **THEN** stop obsolete audio, ignore old callbacks, and release its clock hold; a late clip can populate the cache but cannot speak for the next prompt

#### Scenario: Retain an explicit browser-only preference
- **WHEN** the learner chooses Browser voice or mutes and later reloads or updates
- **THEN** retain the choice and do not request recorded audio while disabled or browser-only
- **AND** keep the written prompt usable without either engine

## REMOVED Requirements

### Requirement: Default to background Kokoro with deadline fallback
**Reason**: Published recordings replace on-device Kokoro generation as the default voice source.

**Migration**: Treat the saved Kokoro selection as a preference for prerecorded voice. Preserve mute and the explicit Browser voice choice, retain legacy clips for prior releases, and use the prerecorded deadline and fallback contract on the new release.

### Requirement: Prepare and reuse audio in the background
**Reason**: There is no synthesis worker to warm up or recover.

**Migration**: Prefetch the same upcoming prompts and prepare the offline catalog by downloading missing recordings instead of generating them.

### Requirement: Reuse compatible versioned voice clips
**Reason**: The new recordings and Kokoro WAVs are different renderings.

**Migration**: Preserve the store and legacy keys for older releases. The new mode caches and reuses recordings by its own compatible render identity.
