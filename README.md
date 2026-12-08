# KEYCRAFT

Adaptive piano theory practice with Web MIDI, browser-local progress, and optional prerecorded or browser voice prompts.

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

`dist/` is generated static output. Use the production preview to verify installation, offline practice, and updates; the development server does not register a service worker. A normal local build has no narration catalog and uses Browser voice or text.

Run the production Chromium regressions separately from `npm test` and the Pages gate:

```sh
npx playwright install chromium
npm run test:browser
```

The browser tests run on disposable loopback sites. They exercise coordinated saves, backup restore, preview worker scope, narration playback, and safe updates. They use simulated storage faults and MIDI permission requests and non-speech test audio; no physical MIDI device or licensed audio is required.

Run `npm run test:publisher` with Python 3 to exercise preview intake and reconciliation without GitHub credentials. Read-only PR checks run that suite as well.

## Publish to GitHub Pages

1. A repository administrator sets **Settings → Pages → Build and deployment → Source** to **GitHub Actions** and makes sure the `github-pages` environment allows deployments from `main`.
2. Open a pull request to run the [read-only checks workflow](.github/workflows/checks.yml). It cannot build previews, publish to Pages, or render narration. A separate workflow on `main` checks and builds previews for eligible contributors.
3. Push to `main` only after public voice clearance is recorded. The [Pages workflow](.github/workflows/pages.yml) checks that exact revision, renders its narration catalog, and verifies the site before upload. Missing clearance, incomplete audio, or a failed check leaves the previous site live. No local rebuild is needed for Pages.
4. Open **Actions → Deploy to GitHub Pages** and select the run for that commit. Check that `checks`, `build`, and `deploy` succeeded. Open the URL shown by the `deploy` job (normally `https://xaviergmail.github.io/keycraft/`) and answer a drill to confirm the site works.

Progress and cached voice clips stay on the browser origin where they were saved. Data from localhost does not carry over to GitHub Pages.

### Narration release clearance

Eligible recorded-voice previews and the official Pages build use the same [render action](.github/actions/render-narration/action.yml): Piper 1.4.2 and ONNX Runtime 1.24.4 on Python 3.12, the [pinned Lessac Medium voice](https://huggingface.co/rhasspy/piper-voices/blob/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/en/en_US/lessac/medium/MODEL_CARD), and FFmpeg/libopus at a 24 kb/s target. [`tools/render-voice.py`](tools/render-voice.py) verifies model and config digests and uses the checked revision's `voiceCatalog()` for exact text keys. Sites include the index and clips, not the renderer or model. The official worker precaches the index, not the clips.

The maintainer cleared the generated Lessac clips for KeyCraft's non-commercial educational use in [#10](https://github.com/xaviergmail/keycraft/issues/10). Set the source repository's `KEYCRAFT_LESSAC_CLEARANCE` Actions **variable** to the public JSON record: `modelSha256` (the pinned `MODEL_SHA`), `use` (`public-keycraft-pages-opus`), `reference` (the HTTPS clearance record), and `attribution` (the public voice and dataset credit). Both builds require that record and publish the credit. Do not put credentials in the variable or expose environment secrets to preview builds; the official `narration-release` environment remains restricted to `main`. Revisit clearance before changing the voice or use.

### PR previews

Preview links use `https://xaviergmail.github.io/keycraft-previews/pr/<number>/`. They share production browser storage because the host is the same; use a separate browser profile to keep your progress separate. Previews have no install manifest or service worker. If the checked revision includes recorded narration, its preview serves its own verified catalog. Select **Spoken prompts → Voice engine → Recorded voice**, start a drill, and use **Replay prompt** to hear its recording after a cold fetch.

Previews are limited to open same-repository PRs targeting `main`, including drafts. The author and requesting actor need current repository write, maintain, or admin access; a prior contribution alone does not qualify. Forks receive ordinary read-only checks even if their authors have write access. Both [preview builds](.github/workflows/build-previews.yml) and [publication](.github/workflows/publish-previews.yml) are controlled by `main`.

To build and verify a local preview:

```sh
head=$(git rev-parse HEAD)
KEYCRAFT_PREVIEW_PR=1 KEYCRAFT_PREVIEW_HEAD="$head" KEYCRAFT_PREVIEW_MERGE="$head" npm run build -- --mode pr-preview
node tools/verify-site.mjs dist --preview 1 "$head" "$head"
npm run preview
```

To audition a local staged catalog, set `KEYCRAFT_VOICE_DIR` for the Vite build and append `--require-voice` to the verification command.

#### Maintainer setup and rollback

1. Use GitHub Actions Pages in `xaviergmail/keycraft-previews`. Install [`tools/preview-host.yml`](tools/preview-host.yml) there as `.github/workflows/pages.yml`. Restrict the destination `github-pages` environment to `main`.
2. Generate a dedicated Ed25519 SSH deploy key. Install its public half with **Allow write access** in the sibling repository's **Settings → Deploy keys**, not in the source repository. Store the private half as `KEYCRAFT_PREVIEW_DEPLOY_KEY` in the source's `main`-restricted `preview-publish` environment. No GitHub App or cross-repository API token is needed.
3. In the source repository's Actions policies, target only `.github/workflows/publish-previews.yml` and allow `workflow_run`, `pull_request_target`, `schedule`, and `workflow_dispatch`. Public repositories block `pull_request_target` by default. This exception lets the trusted publisher handle PR close events as metadata; it never checks out PR code.
4. Once both trusted workflow files are on `main`, the event policy is active, and the sibling key scope is verified, set source repository variable `KEYCRAFT_PREVIEWS_ENABLED` to `true`. For an existing eligible PR, run `gh workflow run build-previews.yml --ref main -f pr=11` (replace `11` with its number).
5. A **Live** comment names the checked head and merge revisions verified on Pages. **Stale** means the link, if present, serves the last good revision. **Retired** means the verified Pages snapshot removed the URL. Retry the sibling deployment on its current `main` and then rerun the source publisher (use the close-event run for a failed retirement). This does not deploy the official site.

To stop publishing, unset `KEYCRAFT_PREVIEWS_ENABLED`, revoke the sibling deploy key, and remove the source environment secret and publisher event policy. To remove existing previews, disable Pages on the sibling repository.

## Practice

**Just Practice** and **Start suggested drill** mix focus practice with earlier material that is due for review. A new lesson is offered after every admitted lesson meets the mastery gate, including four consecutive unaided clears in each of its 17 spelled keys. Hints and worked examples help you learn but don't count toward independent recall.

The **Guided curriculum** panel names the lesson and requirements that still need work, including exact key spellings. It also shows whether the next offer is eligible or paused after a decline.

**Free Play** lets you choose a key, lesson, or full section without advancing the guided path. Lesson scores keep enharmonic spellings such as G♯ and A♭ separate.

Same-origin tabs save individual practice results together in IndexedDB. KeyCraft keeps a backward-readable localStorage copy for older releases. If an older tab overwrites that copy, KeyCraft can preserve a version it observes as a separate **Export save recovery** download; it cannot reconstruct writes it never saw. If saving is interrupted, keep the tab open, retry saving, or export your current progress. Exporting never marks pending progress as saved.

Prerecorded voice fetches only needed clips and saves them for replay. If a recording is unavailable or slow, KeyCraft uses Browser voice or text without waiting more than 100 ms for the clip. **Download voice catalog** saves the rest explicitly for offline use; it is not required for offline practice. Instrument audio comes from your piano.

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
