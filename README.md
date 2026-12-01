# KEYCRAFT

Adaptive piano theory practice with Web MIDI, browser-local progress, and optional Kokoro voice prompts.

## Run locally

Use Node.js 24 or later:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. KeyCraft requests Web MIDI access automatically where supported. You can also play with the on-screen piano or the computer keyboard; the octave controls shift the computer keys' range.

## Verify and build

```sh
npm run check
npm test
npm run build
node tools/verify-site.mjs dist
npm run preview
```

`dist/` is generated static output. Use the production preview to verify installation, offline practice, and updates; the development server does not register a service worker.

Run the production Chromium regressions separately from `npm test` and the Pages gate:

```sh
npx playwright install chromium
npm run test:browser
```

The browser tests exercise coordinated saves, backup restore, and updates in disposable profiles on loopback `/keycraft/` origins. They simulate storage faults, an older writer, and MIDI permission requests; no native permission prompt or physical MIDI device is required. Temporary releases and browser profiles are removed at teardown.

## Publish to GitHub Pages

1. A repository administrator sets **Settings → Pages → Build and deployment → Source** to **GitHub Actions** and makes sure the `github-pages` environment allows deployments from `main`.
2. Open a pull request to run the [read-only checks workflow](.github/workflows/checks.yml). It uses Node 24, `npm ci`, `npm run check`, and `npm test`; it cannot publish to Pages.
3. Push to `main`. The [Pages workflow](.github/workflows/pages.yml) runs the same checks against the exact pushed commit. Only then does it build, verify, and upload that commit's site. A failed prerequisite leaves the previous site live. No local rebuild is needed for Pages.
4. Open **Actions → Deploy to GitHub Pages** and select the run for that commit. Check that `checks`, `build`, and `deploy` succeeded. Open the URL shown by the `deploy` job (normally `https://xaviergmail.github.io/keycraft/`) and answer a drill to confirm the site works.

Progress and cached voice clips stay on the browser origin where they were saved. Data from localhost does not carry over to GitHub Pages.

## Practice

**Just Practice** and **Start suggested drill** mix focus practice with earlier material that is due for review. A new lesson is offered after every admitted lesson meets the mastery gate, including four consecutive unaided clears in each of its 17 spelled keys. Hints and worked examples help you learn but don't count toward independent recall.

The **Guided curriculum** panel names the lesson and requirements that still need work, including exact key spellings. It also shows whether the next offer is eligible or paused after a decline.

**Free Play** lets you choose a key, lesson, or full section without advancing the guided path. Lesson scores keep enharmonic spellings such as G♯ and A♭ separate.

Same-origin tabs save individual practice results together in IndexedDB. KeyCraft keeps a backward-readable localStorage copy for older releases. If an older tab overwrites that copy, KeyCraft can preserve a version it observes as a separate **Export save recovery** download; it cannot reconstruct writes it never saw. If saving is interrupted, keep the tab open, retry saving, or export your current progress. Exporting never marks pending progress as saved.

Kokoro prepares spoken prompts in the background after a model download. If a clip isn't ready, KeyCraft tries browser speech without waiting for synthesis. Once offline practice is ready, you can reload and train without downloading the model. Instrument audio comes from your piano.

## Back up or restore progress

1. Choose **Export progress** to download a KeyCraft JSON backup.
2. At **Ready to play** in the destination browser, choose **Restore progress** and open that file. Review the preview. **Export current progress** is optional.
3. Choose **Replace progress** to replace the destination's entire save, including any unsaved progress in that tab. Cancel to keep the current save. If progress changed during preview, choose the backup again.

Export and restore work offline. A file can carry progress to another browser profile or origin, but it does not merge saves or transfer voice settings, cached clips, or device connections. **Export save recovery** is for inspecting a conflicting save, not a restorable progress backup.

## Offline updates

KeyCraft starts from its offline copy and checks for new releases in the background. A verified update can reload an untouched tab on launch or after **Stop practice**, **End drill**, or **Back to ready**. It leaves active drills, other tabs, and in-progress setup alone.

If the reload has to wait, look for **Reload to update** beside the practice routes. Use it from **Ready to play** once the notice's blockers clear. It resets temporary drill settings, not saved progress or cached voice clips. If progress couldn't be saved, export a backup before leaving the tab.

If the browser still loads the previous shell after a switch, that tab can retry the same verified release with **Reload to update**. A background MIDI permission request does not block a switch; a connection you started from **Connect MIDI** can defer it while the request is pending.

Older releases need one manual switch: while at **Ready to play**, use **Offline practice → Reload to update**. Alternatively, close all old KeyCraft tabs and installed windows after the new release is ready, then reopen. A normal refresh can still serve the old release; don't clear site data.
