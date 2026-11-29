# Tasks

## 1. Shared design language

- [x] 1.1 Define the Blue Note Room roles and shared styles in `src/style.css`: dark page and wine cue, cream type, brass rules and states, original font stacks, print texture and offset shadows. Check that shared headings, controls, cards, progress and focus use those roles rather than per-view palettes or external assets.
- [x] 1.2 Add the Blue Note Room guidance to `AGENTS.md`. Verify it names original 03, documents typography, palette roles, layout and interactive states, and points contributors to the maintained styles and components without requiring the gallery.

## 2. Practice room shell

- [x] 2.1 Adapt `src/App.svelte` and `src/Catalog.svelte` to the original masthead, ruled routes and numbered set list. Keep one real Just Practice toggle, a working Free Play jump, Start suggested drill, and all section/lesson/key disclosures and launches. Check keyboard activation of both top routes and current-lesson indication with real catalog data.
- [x] 2.2 Compose the stage and support rails in the shared layout. Show the live prompt in the wine card without the decorative headline or its gap, use real round and step states, and put Last note, Held and octave controls by the piano. Check ready and timed or untimed exercise controls remain available, the cue and keyboard precede secondary content on phones, and no unresolved narrow layout causes page-wide overflow.

## 3. Shared instrument and supporting views

- [x] 3.1 Apply the warm key finishes to the existing `Piano.svelte`, keeping its local scroller, 36 named notes, geometry and handlers. Check white and black key activation, register changes, and distinguish focus, target, held and latched states in the live, teaching and continuation keyboards.
- [x] 3.2 Carry the shared treatments through hint and Theory Lens, both native dialogs, result totals, `RunHistory.svelte`, and the progress, voice and offline panels. Check Escape and continuation focus, the chart legend and readable values, actual next-level XP and status text, and readable state cues without relying on color or narration.

## 4. Built release and integration

- [x] 4.1 Align the existing `index.html` and manifest colors and recolor the three existing SVG icons without changing their geometry, roles or paths. Check the browser and manifest use the same ink color and the existing start URL, scope and identity are unchanged.
- [x] 4.2 Run `npm run check`, then `npm run build && node tools/verify-site.mjs dist` on the final sources. In a managed browser, compare ready and live practice at desktop, intermediate and phone widths (e.g. 1280, 768 and 390px) with original 03 or the design recipes; check contrast, focus, and scroll bounds. Exercise Just Practice and a fixed-key Free Play drill through teaching, a note entry, a hint or skip, and results/continuation; use an eligible synthetic save for the native next-lesson dialog. Confirm no decorative headline, sample stats, or placeholder actions render.
- [x] 4.3 Serve the built site below `/keycraft/` on a disposable origin. When offline practice is ready, reload offline and play using the themed shell, then reload and export to confirm saved progress still works. Check the production assets are local under the deployment path and do not include the preview gallery. Do not push or deploy as part of verification.
