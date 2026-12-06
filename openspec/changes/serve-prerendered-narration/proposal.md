# Proposal

## Why

KeyCraft currently asks each browser to download a model and synthesize the same narration catalog. The [Piper/Lessac CI benchmark](https://github.com/xaviergmail/keycraft/pull/8#issuecomment-7364972275) rendered all 1,332 prompts in 2m 56s and produced 7.30 MB of Opus audio, making it practical to render once per release and serve individual clips on demand.

## What Changes

- Render the exact reachable narration catalog with Piper `en_US-lessac-medium` to Ogg Opus in the checked Pages build. Publish the verified clips and a release-bound index as static files on the existing Pages origin and path. Public release requires documented clearance for distributing the rendered voice.
- **BREAKING:** Replace the default Kokoro voice with prerecorded narration. Remove browser model downloads and synthesis. Old Kokoro clips are not compatible with the new voice and are not played by it; leave the old cache intact for older clients. Keep mute and the explicit Browser voice preference.
- Fetch current and predictable next clips on demand, reuse matching clips from on-device storage across reloads, and keep Browser voice and written prompts as fallbacks. Allow no more than 100 ms for a prerecorded clip to become ready; a late download must not interrupt fallback.
- Change the optional catalog preparation action to download missing clips for offline use. Show the download size and durable progress; don't download the catalog during installation or ordinary practice.
- No backend, transfer of player data, hosting move, autoplay policy change, or change to drills, scoring, or stored progress. This uses the Piper/Lessac path evaluated in #8. [Maintainer clearance in #10](https://github.com/xaviergmail/keycraft/issues/10) covers the generated clips for KeyCraft's educational, non-commercial Pages use, not redistribution of the model or a change in use. Related to [#7](https://github.com/xaviergmail/keycraft/issues/7).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `spoken-prompts`: Serve and cache prerecorded clips instead of generating them in the browser; preserve prompt identity, replay, preference, and timing guarantees.
- `installable-web-app`: Keep audio downloads outside core offline readiness; preserve compatible saved audio across reloads and safe updates.
- `pwa-release`: Generate and verify a matching narration catalog in the exact-revision Pages build without precaching the audio payload or publishing model inputs.

## Impact

`src/voice.ts`, `src/App.svelte`, and voice tests change; `src/voice-worker.ts` and its client runtime dependencies are retired. `src/prompts.ts` remains the source of reachable speech text. The Pages build, Vite PWA tooling, release verifier, and release and browser tests gain the optional media path. Piper, the pinned voice model, and FFmpeg/libopus are build-time inputs only.
