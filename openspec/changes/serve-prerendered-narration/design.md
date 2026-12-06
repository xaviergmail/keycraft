# Design

## Context

`voiceCatalog()` in `src/prompts.ts` already deduplicates the actual lesson, standalone, progression, and continuation text. `src/voice.ts` owns playback, the lookup deadline, the `keycraft-prompt-audio` cache, and the Kokoro worker queue. `src/App.svelte` passes next-stage text to the voice controller and blocks safe update activation during catalog preparation. Neither the game nor the prompt selection needs to change. PR #8 proves one native rendering path, not pronunciation, redistribution rights, or browser playback.

`tools/pwa.mjs` hashes the Vite bundle and required public files into the verified offline release. `tools/verify-site.mjs` rejects files outside that closure. The media needs a verified optional asset closure of its own, not a looser allowlist or a larger precache.

## Goals / Non-Goals

**Goals:** Use a single catalog source; bind the voice index to the exact app release; make individual clips reusable across app releases without confusing different voices; keep playback and update safety independent of network work.

**Non-Goals:** A synthesis service, a second delivery origin, per-learner audio generation, a second media encoding, or changes to how drills are selected and scored.

## Decisions

### Render in the existing checked Pages build

After the existing checks pass, enumerate `voiceCatalog()` with Node 24 from that checkout. Adapt the serial renderer proven in [PR #8](https://github.com/xaviergmail/keycraft/pull/8): Piper 1.4.2 / ONNX Runtime 1.24.4 on Python 3.12, the pinned `en_US-lessac-medium` model and config verified by SHA-256, and FFmpeg/libopus at a 24 kb/s target in an Ogg container. Keep the original catalog string as lookup identity; map the Kokoro-only `Eh` token to `Ay` for Piper. Validate audible letter names, accidentals, compact chord names and progression cues before signing off on that mapping. Pin or record the exact toolchain and render settings. Verify nonempty output and a complete index; report elapsed time, clip count, and payload bytes. The count comes from the catalog, not the previous benchmark.

Use a clean generated `.build/voice` directory and keep the model and Python environment outside the site artifact. Require a verified generated catalog in the Pages build; a local development/build run without those inputs explicitly uses Browser voice or text. This preserves an ordinary Node-only developer loop without allowing a production build to silently omit the recordings. Do not merge the benchmark-only PR workflow or publish audio from PRs. Static files on Pages avoid a new server or CDN and keep the build, application, and content in one deployment.

### Bind the index to the app; exclude media from the shell

The index records its schema, render profile, total download bytes, and a mapping from exact narration text to clip byte count and SHA-256. The production build emits that index at `assets/voice-index.<hash>.json` and stamps a relative `keycraft-voice-index` reference into the HTML before computing the PWA release ID. The index participates in the verified core precache; clip bytes do not. The voice controller loads only its page's index and resolves `voice/<clip-sha256>.opus` against the app scope for both `/` and `/keycraft/`. Do not resolve a mutable `latest` catalog, arbitrary index URLs, or paths outside the app.

Stage media under `dist/voice/` after Vite's normal bundle assembly so it is not counted among the required bundle files. Extend the release verifier to require the index when building Pages and compare its exact text coverage, relative paths, sizes and digests with the staged output. Reject unindexed media, invalid or missing entries, and media in the precache. Keep the existing checks and Pages deployment ordering. Hash-addressed URLs are immutable even when Piper produces slightly different bytes from the same settings.

### Keep rendering compatibility separate from file integrity

Keep the existing origin-local IndexedDB database and store without changing its schema. Give recorded clips their own key namespace: exact source text plus a render-profile fingerprint that covers model/config digests, synthesis and phonemizer versions, pronunciation rules, voice/speed, and encoding settings. Do not key by the app release ID or the current file digest alone. Two valid rerenders with the same inputs can reuse compatible saved audio even if the encoded bytes differ. Changed pronunciation or render settings need a new profile. Leave legacy Kokoro entries untouched; do not read them as Piper recordings.

For new downloads, require a successful same-scope response, the indexed length, and the exact indexed digest before playback or saving. Store verified blobs as Ogg Opus. The latest published digest checks the network response, not older saved blobs with the same compatible render key. Evict a recorded blob if it fails decoding; an autoplay denial does not invalidate it. Keep the bounded recent-clip cache so storage denial or a failed write doesn't prevent current-tab replay. Count offline progress only after a matching entry is found or a write commits.

### Reuse the playback lifecycle and keep network work bounded

In recorded mode, use memory, then IndexedDB, then the indexed clip request. One 100 ms playback deadline covers lookup and any fast network hit; don't add a second wait for the network or hold the game clock while waiting. A later valid result can populate the cache and make Replay useful, never restart or interrupt fallback. Reuse existing prompt/playback tokens, user-activation guidance, browser-speech normalization and the `onPlaying` clock contract. Remove the worker, model fetch, and generation-specific status and watchdog code.

Keep one in-flight request per clip identity per tab. Give current and next-stage clips priority and reserve a request slot while a bulk download is running. Bound requests and cache operations so a stalled resource cannot prevent later clips from loading. The explicit **Download voice catalog** action uses the same queue, reports the indexed clip size before starting and saved/total progress during the download, and skips compatible cached clips. Mute or Browser voice stops playback and recorded downloads. Only an active explicit catalog download retains the existing update blocker; ordinary clip or index fetches do not.

## Risks / Trade-offs

- **Distribution:** The [pinned Lessac model card](https://huggingface.co/rhasspy/piper-voices/blob/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/en_US/lessac/medium/MODEL_CARD) points to the [Blizzard research dataset terms](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html). Record the maintainer's [educational, non-commercial clearance in #10](https://github.com/xaviergmail/keycraft/issues/10) and credit Piper, Lessac, and the CSTR Blizzard Challenge 2013 dataset in the release index. Keep the model out of the site. Reassess clearance before changing the voice or scope of use.
- **Codec support:** The benchmark used Ogg, not just the Opus codec. [WebKit added Ogg Opus in Safari 18.4 on supported OS versions](https://webkit.org/blog/16574/webkit-in-safari-18-4/). Detect container support and test actual playback; older browsers without it use browser speech or text without a useless media download.
- **Cold network and deploy turnover:** A first request can miss the deadline, and a previous release's uncached optional clip can disappear on the next deploy. Cache-aside playback, next-stage lookahead, and the existing fallback keep drills usable; the old tab keeps its own index and already cached compatible clips. Never fetch a successor index for an older active client.

## Migration Plan

Map a saved `neural` engine choice to prerecorded mode; preserve the saved `browser` choice and on/off setting under the same preference keys. Keep the existing voice store and all progress unchanged. Verify both browser modes, offline playback, and two successive releases on a disposable `/keycraft/` origin before publishing. A failed build does not replace the live release; a normal Pages rollback can read the original preferences and cache without rewriting either database.
