# Tasks

## 1. Voice inputs and catalog generation

- [x] 1.1 Record the pinned Lessac model/config provenance and clearance to distribute its rendered output on public Pages, with any required attribution. Verify the clearance covers the selected voice and use; no public clips or rollout without it.
- [x] 1.2 Adapt the Piper/Opus renderer from PR #8 for the exact `voiceCatalog()` of the checked revision. Stage a clean index and content-addressed clips; record profile, bytes, count, and stage timings. Run a real short render through `ffprobe` and confirm each sample resolves under its original prompt text, including `Eh` mapped to `Ay` only for synthesis.

## 2. Release integration

- [x] 2.1 Bind the generated index to the PWA release in `tools/pwa.mjs` and copy indexed media outside the precached bundle. In `tests/release.test.ts` verify that changing the index changes release identity while no Opus clip enters the worker precache.
- [x] 2.2 Extend `tools/verify-site.mjs` to require and verify the full index/media closure for Pages. Cover rejection of missing, duplicate, mismatched, escaped, and stale entries and keep a local, no-catalog build verifiable.
- [x] 2.3 Wire generation and required catalog verification into the existing checked `main` Pages build; do not change PR permissions or the deployment gate. Run `actionlint`, verify failure cannot reach upload, and update the README with the production and local build paths. After clearance, verify one complete clean build and record its actual render time and bytes.

## 3. Browser delivery and preferences

- [x] 3.1 In `src/voice.ts`, load the page's index and fetch only its indexed clips, validating downloaded bytes before playback/cache. Use distinct compatible-render keys in the existing store. Cover reuse across release IDs, changed render settings, legacy entries, bad responses, and write failure in `tests/voice.test.ts`.
- [x] 3.2 Replace synthesis jobs with a bounded, deduplicated download queue for active/next prompts and explicit catalog download. Verify the shared 100 ms deadline, priority while bulk is busy, accurate persisted progress and resuming missing clips, fallback only once, and no stale playback or clock hold after skip, mute, or an engine change.
- [x] 3.3 Update `src/App.svelte` with recorded and Browser voice choices and a size-labeled **Download voice catalog** action. Preserve mute and explicit Browser voice settings, Replay, and the bulk-only update blocker. Remove `src/voice-worker.ts`, unused worker wiring, obsolete mocks, and model-download copy. Run `npm run check` and the focused voice and release tests; update current usage and contributor guidance for the cutover.

## 4. Packaged app acceptance

- [x] 4.1 Use the existing disposable production test setup to verify playback from `/` and `/keycraft/`, a cold clip fetch followed by cache reuse after offline reload, and no Opus fetch during core offline installation or in muted/Browser voice mode. Exercise missing, slow, and unsupported audio without blocking input.
- [x] 4.2 Audition actual packaged audio in Chromium and an Ogg Opus-capable Safari/WebKit target. Verify letter A, sharps/flats, compact chord names, requested guide tones and progression stages, and Replay; verify an unsupported container uses browser speech or text rather than requesting recorded media.
- [x] 4.3 Serve successive releases while a chord progression and an explicit catalog download are active. Verify update deferral, compatible clip reuse, safe fallback for absent old uncached clips, isolation of incompatible clips, and unchanged saved progress after a safe reload.

## Verification

- Local renderer smoke: four pinned Lessac clips, 15,963 encoded bytes in 3.782 seconds. `ffprobe` identified Opus; Chromium and WebKit decoded and replayed the four private samples. Playback was instrumented, not a listening sign-off. No rendered speech was uploaded.
- `npm run check`, focused voice/release tests, `actionlint`, and Chromium packaged-app tests passed. Successive releases kept the old app through a progression stage and bulk download without losing progress, reused compatible recordings, fell back for an actual retired clip URL, and fetched fresh audio for an incompatible rendering.
- The [maintainer clearance in #10](https://github.com/xaviergmail/keycraft/issues/10#issuecomment-7465809731) was accepted with the pinned model digest and attribution. Use the same public clearance record for release and preview rendering. No change in authorized use or model redistribution.
- Authorized full rehearsal: 1,332 clips, 7,288,357 Opus bytes, 240.274 seconds local render. The clean Vite output passed `tools/verify-site.mjs --require-voice`; neither clips nor the model were uploaded from the rehearsal.
- Chromium decoded six real catalog clips covering A, sharps/flats, a compact chord name, guide tones, and a progression cue. The maintainer [signed off in #13](https://github.com/xaviergmail/keycraft/issues/13#issuecomment-7510712896) and approved serving recordings on eligible PR previews before merging.
