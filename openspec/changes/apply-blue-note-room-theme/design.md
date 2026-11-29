# Design

## Context

`src/App.svelte` already owns the screen, dialogs, and focus transitions; `src/main.ts` imports `src/style.css` once. `Catalog.svelte`, `Piano.svelte`, and `RunHistory.svelte` own catalog disclosure, piano rendering, and chart presentation, respectively. The room is a presentation layer over those boundaries, not a second app shell or a new source of exercise state.

Use **03 / Blue Note Room** in `docs/ui-previews/keycraft-main-page-previews.html#03` when the local gallery is available. The recipes below are the fallback reference for a clean checkout. The gallery and its later variants are not build inputs.

## Goals / Non-Goals

**Goals:** Transfer the original print-program proportions and finish to real data, keep the live cue and piano together, and let existing components inherit one design language. Document the rules that should survive new screens.

**Non-Goals:** No component library, theming runtime, downloaded assets, alternate palette, notation, or change to the Svelte app's exercise, input, persistence, or worker lifecycle.

## Decisions

### 1. Define roles once in the existing global stylesheet

Use `src/style.css` for the page, shared tokens, masthead, panels, actions, section headings, step states, and form/status styles. Keep structural or geometric CSS scoped to the existing components. Do not add a parallel theme stylesheet, per-screen palette, or generic wrappers merely to replace shared class rules.

| Role | Original recipe |
| --- | --- |
| Page and dark surfaces | Ink `#241318`, soft ink `#3a2025`, plum `#351b2a`; page wash `#211117 → #321a25 53% → #27131d` at 132°, with a soft warm radial highlight above the stage |
| Cue and current emphasis | Wine `#56212c` cue base, with the original 135° `rgba(123,39,48,.65) → rgba(65,25,37,.82)` wash; oxblood `#711f2b` for the current lesson and held-key family |
| Text | Cream `#f3e6c9`, muted cream `#cfbea0`, and paper `#ead9b8` for serif headings and labels |
| Brass | `#c79d56` for the K seal, selected control fills, and XP meter; `#e3c47d` for focus rings, active steps and emphasis. Use ink text on solid brass. |
| Rules and signals | One-pixel brass rules (`rgba(221,191,132,.34)`) and faint cream dividers (`rgba(243,230,201,.14)`); sage `#a9bd91` for positive status and a distinct warm error color with readable error text |
| Piano | Whites `#f9ebcf → #e9d5ad → #ccb78d`, with dark labels; blacks `#1a1014 → #45262b → #150a0f`, with cream labels. Held uses `#8f343a → #692330 → #4e1a26` with a bright edge; preserve a separate target bar and a non-color latch marker. |

Keep `Georgia, "Times New Roman", serif` for the brand, cue, and featured numerals; `"Arial Narrow", "Helvetica Neue", Arial, sans-serif` for the UI. Use regular-weight serif display, small tracked uppercase kickers with a trailing rule, nearly square controls, and restrained 3–7px zero-blur offset shadows rather than rounded cards or soft glows. Keep the subtle static dot grain and cue's faint note watermark as non-interactive decoration, not text feedback. Put texture behind content; do not mask overflow or cover focus outlines to reproduce the preview. Small print in the mock is a motif, not a required minimum size.

### 2. Preserve the room's composition with working navigation

Use a centered frame up to the preview's 1440px, the brass seal and room stamp, and the ruled route strip. Move the existing Just Practice action to the strip (one instance, same handler and stop state); use a real in-page Free Play link to the catalog. Retain Start suggested drill, the expandable learning path, and all standalone settings. Do not use simulated tabs, an avatar, invented time-of-day status, or inert Help. Render MIDI and voice signals only from live status and preserve their settings and retry actions.

- **Desktop, above about 900px:** numbered set list and guided information on the left; exercise and instrument in the center; progress and app support in a slim right rail. Allow long, actual section names to wrap. `Catalog.svelte` numbers the real section disclosure rows in their existing order and accents the current section from the prompt, without changing section, lesson, or spelled-key actions.
- **Intermediate, approximately 651–900px:** retain the exercise beside the two support regions, which stack in the other column. Use flexible tracks and wrapping controls rather than desktop minimum widths on descendants.
- **Phone, at or below about 650px:** route strip, exercise and piano, progress, then catalog and guided information. Keep that task-first order in the markup and use grid areas to position whole regions at larger widths. Do not use positive `tabindex` or responsive duplicate mounts; check the actual tab sequence and Free Play jump at each size.

The center cue starts with the real drill metadata and prompt, not a replacement hero. Keep `KeyCraft` as the document heading and the existing focus targets `#drill-title` and `#challenge-title`; give the active prompt display emphasis inside the wine cue. Keep ready settings reachable but put the active cue and piano ahead of setup and secondary explanation. Place `Last note`, `Held`, and octave controls with the instrument; leave hint, replay, skip, Theory Lens and the staged feedback connected to their existing conditions. Use the original tint/solid/dashed treatment for reached/current/pending steps with the existing labels and semantic cues. Do not reproduce a fixed eight-step strip or reveal notes the trainer hasn't disclosed.

### 3. Reuse the actual instrument, results and dialogs

`Piano.svelte` already renders all 36 MIDI notes (48–83) with calculated white and black positions, named buttons, and latch state. Keep that geometry, local scroller, focus stacking, and handlers in all three uses: live, teaching, continuation. Tokenize the key finish and distinguish target bar, held fill, latched marker, and keyboard focus without relying only on hue. Keep the native teaching and advance dialogs and use the same cue/card, button and focus rules there. Theme the `RunHistory.svelte` chart grid, text and series against the room surface; preserve its plotted series, dash differentiation, legend and readable value table. Existing `GameView`, catalog, input, and storage code remain the data and behavior source.

### 4. Make the language maintainable and offline by default

Add a short Blue Note Room section to `AGENTS.md`: original reference and excluded headline; surface and text roles; serif/UI stacks; rules, shadows, and state cues; three-region layout and mobile priority; existing style and component entry points; and what to inspect when adding a control or panel. Treat CSS tokens as the maintained values and the guidance as usage rules, not another stylesheet.

Set `index.html` theme color and both manifest colors to the room ink; recolor the existing SVG icons in place, keeping their piano geometry, roles, and paths. Let Vite and `tools/pwa.mjs` hash the changed bundled and static content as usual. No new precache entries, network requests, base-path changes, or preview files in the release.

## Risks / Trade-offs

- **The preview is a simple scene; real screens contain long names, dense dialogs and longer keyboards.** Preserve the visual hierarchy, not the mock's tiny type or fixed dimensions. Let catalog text and action groups wrap, and limit overflow to the piano and history scrollers.
- **Recoloring can obscure state and focus.** Check usable text contrast on the actual gradients, in the brass-selected state, and on both key colors. Keep status text, step labels, an independent focus outline, and the chart table even when color or sound is unavailable.
- **Repositioning controls can break keyboard and dialog flow even without editing game logic.** Keep bindings and semantic controls, verify fragment navigation and focus on the drill, dialog dismissal, and results using the keyboard, and avoid swapping view nodes at viewport breakpoints.
- **Accepted pacing documentation predates the deployed rebuild.** Preserve the running full-mastery behavior described in the completed rebuild change; do not reconcile or archive the older changes as part of this reskin.

## Migration Plan

Ship as a normal static release after the production build and a browser smoke test at `/keycraft/`. Verify offline reload of that build on a disposable origin. No save migration or deployment changes; release only through the existing authorized workflow. If rolled back, rebuild the prior source revision as a complete release so clients use the existing safe-update lifecycle with their progress intact.
