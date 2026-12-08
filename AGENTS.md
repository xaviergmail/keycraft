# Repository Guidelines

Follow [RULES.md](RULES.md) for tracking deferred work.

## Project Overview

KeyCraft is a browser-only adaptive piano theory trainer for notes, intervals, scales, chords, and jazz harmony. Play with Web MIDI, the on-screen piano, or a computer keyboard. Progress stays in the browser; spoken prompts are optional.

## Architecture & Data Flow

- `src/catalog.ts` owns stable lesson IDs and musical recipes. `src/prompts.ts` generates stable, spelled prompts for practice, worked examples, and continuation. Keep pitch classes for judging separate from spelled keys for scoring.
- `src/game.ts` owns the active exercise and clocks; `src/evaluate.ts` judges scope-local notes from `src/input.ts`. Keep teaching and continuation unscored and release old latched input without erasing other owners. `src/schedule.ts` gates admission on full-path mastery and chooses focus and review.
- `src/record.ts` and `src/results.ts` commit and summarize outcomes; `src/storage.ts` migrates and persists `keycraft-midi-arcade-v1`. `src/voice.ts` plays and caches indexed recordings or uses Browser voice. `voiceCatalog()` in `src/prompts.ts` is the render inventory.

## Key Directories

- `src/` is the editable Svelte/TypeScript app; `tests/` contains focused Node, Chromium, and Python preview publisher checks. `public/` contains install assets; `tools/` builds and verifies the static release.
- `dist/` is the generated build used by Pages. Do not put editable source or checked-in assets there. `docs/initial-chat.md` is a historical handoff, not a spec.
- `openspec/` holds accepted specs in `specs/` and proposals in `changes/`. OMP discovers the workflow skills in `.agents/skills/`; use `/skill:openspec-explore` to investigate or `/skill:openspec-propose` to draft a change.

## Development Commands

Run from the repository root:

```sh
npm ci
npm run dev
npm run check
node --test tests/game.test.ts                 # Example of a focused check
npm run build && node tools/verify-site.mjs dist
npm run preview                               # Serve the production app and worker
```

The Vite build uses relative asset URLs for both `/` and `/keycraft/`. Do not change the default base or rewrite generated references by hand.

`.github/workflows/pages.yml` rebuilds the checked `main` revision and requires a cleared and verified narration pack before deployment. The read-only PR workflow builds online-only previews separately. The approved sibling Pages path shares production browser storage; use a disposable profile.

## Code Conventions & Common Patterns

- Match existing TypeScript: two spaces, single quotes, semicolons, `camelCase` functions, `UPPER_SNAKE_CASE` constants, kebab-case DOM IDs/classes, and `.ts` extensions on TypeScript imports used by Node tests. Preserve focus and ARIA behavior.
- In CSS, reuse `:root` tokens and match the formatting of neighboring rules; leave unrelated compact blocks alone.
- Use shared state only where needed; pass explicit values and callbacks to helpers rather than introducing a DI layer. Keep session and prompt identity checks around delayed work so stale timers or voice jobs cannot affect the next round. Use `performance.now()` for elapsed response time and `Date.now()` for persisted timestamps.
- Keep the existing storage key, lesson IDs, raw legacy records, and separate `curriculum.courseV3` mastery evidence. A failed migration must not overwrite the original save. Unavailable storage must not stop a run.

## Blue Note Room Design Language

- Follow the original **03 / Blue Note Room** preview, not its variations. The practice cue is the real prompt; omit the decorative “The next note is waiting.” heading and do not copy sample data or controls.
- `src/style.css` owns the warm ink page, wine cue and oxblood emphasis, cream/paper text, brass rules and selected states, and cream/dark piano finishes. Use Georgia display type and the Arial Narrow / Helvetica Neue / Arial UI stack; keep fonts local, corners nearly square, shadows hard-offset, and print texture subtle.
- Use the numbered curriculum rail, central cue and piano, and compact progress rail. At phone widths put practice routes, cue, and piano first; let the instrument and wide chart values scroll locally without clipping the page. Reuse the shared panel/control styles and `src/Catalog.svelte`, `src/Piano.svelte`, and `src/RunHistory.svelte`.
- Keep state readable without color or narration: reached steps carry a check, current steps say “Now,” and pending states use dashed borders. Keep the target bar, held finish, latch marker, and focus outline distinct. Check text and focus contrast against the actual surface and match install branding to the ink palette.

## Important Files

- `index.html`, `src/main.ts`, and `src/App.svelte` are the app entry and Svelte surface; `src/style.css` contains shared theme and layout rules.
- `vite.config.ts` and `tools/pwa.mjs` produce the release. `public/manifest.webmanifest` and the generated worker control only their deployment path. Keep previous assets usable while an older client is still playing.
- `README.md` covers local use and GitHub Pages setup.

## Runtime/Tooling Preferences

Use Node.js 24 or later and npm with the checked-in lockfile; no backend. Web MIDI needs a supported browser, HTTPS or localhost, and permission. Piper/FFmpeg run only at build time. Keep model inputs out of the site and Opus payloads out of the mandatory precache; preserve the 100 ms playback lookup deadline.

## Testing & QA

Use `npm run check` and the relevant `node --test tests/*.test.ts` files; run `npm run test:publisher` for the Python publisher checks. Automated legacy-save tests load synthetic saves from `tests/fixtures/`. [`acceptance.json`](openspec/changes/archive/2026-11-29-rebuild-keycraft-pwa/fixtures/acceptance.json) is historical manual QA evidence, not a test dependency.

Verify actual input, dialogs, summaries, and export in a browser. Serve successive production builds below `/keycraft/` on a disposable origin to check offline reload and safe activation. Publish an update while a chord progression is playing; the old page must stay through feedback and results and switch only at a safe return to Ready. For voice/MIDI, distinguish simulated failures and device input from real audio and hardware checks.
