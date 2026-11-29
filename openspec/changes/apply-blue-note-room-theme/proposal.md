# Proposal

## Why

KeyCraft's working trainer still uses the rebuild's green utility styling. The original **Blue Note Room** preview (03) is the chosen visual direction: a jazz-program layout, oxblood and brass, Georgia display type, and a warm physical piano.

## What Changes

- Establish the original preview's design language as KeyCraft's default. Document the palette, typography, component treatments, and responsive layout in `AGENTS.md` so later work uses the same conventions.
- Put the real drill prompt in the original wine cue card. Omit “The next note is waiting.” without inserting another decorative headline or leaving its space reserved. Keep the numbered set list, compact progress rail, and cream-and-ebony piano treatment.
- Reuse shared theme tokens and styles across controls, practice, results, and dialogs. Use the same piano treatment for live input, worked examples, and continuation previews. Match the page's browser and installed-app colors to the theme.
- Translate the preview into the existing app, not a static clone: keep all current actions, feedback, accessibility, and data. Do not add mock controls, a theme switcher, staff notation from the later variations, or changes to practice rules, saves, or deployment.

## Capabilities

### New Capabilities

- `blue-note-room-theme`: The default jazz-program visual language, its contributor guidance and reusable treatments, and its consistent application to the responsive trainer.

### Modified Capabilities

## Impact

- Presentation: `src/App.svelte`, `src/style.css`, `src/Catalog.svelte`, `src/Piano.svelte`, and `src/RunHistory.svelte`.
- Guidance and branding: `AGENTS.md`, `index.html`, `public/manifest.webmanifest`, and the existing `public/icon*.svg` assets.
- No new dependencies or required downloads. Existing input, teaching, scoring, persistence, installation, and release contracts remain in effect.
