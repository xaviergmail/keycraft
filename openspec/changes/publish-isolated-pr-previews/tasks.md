# Tasks

## 1. Preview build and checks

- [x] 1.1 Add an explicit online-only preview build in Vite and the app shell. Keep relative assets, show PR and head revision, add `noindex`, and disable worker registration, offline status, and the install manifest. In the focused release/browser tests, serve the build below a realistic `pr/<number>/` path, play a drill, and confirm an ordinary production build still installs and goes offline.
- [x] 1.2 Extend `tools/verify-site.mjs` with a preview asset profile without relaxing its default production contract. Cover invalid or missing relative assets, out-of-scope paths, stray install files, narration catalogs, model files, and raw sources in `tests/release.test.ts`. Document the local preview build and verify its output with the preview profile.
- [ ] 1.3 Add the preview build job downstream of successful `.github/workflows/checks.yml` checks, using the same GitHub PR merge SHA. Use only read permissions and a short-retention run-attempt artifact. Validate the workflow with `actionlint` and check that same-repository drafts build, forks still check without an artifact, and failed checks cannot stage a preview.

## 2. Protected preview publishing

- [ ] 2.1 Configure `xaviergmail/keycraft-previews` and `main`-restricted environments. Install the preview-only GitHub App and verify its token cannot write the production repository or deploy to its Pages environment. Document the shared browser origin, setup and rollback; refuse the production repository or incomplete configuration.
- [x] 2.2 Add the trusted default-branch workflow and artifact intake. Verify the source workflow, eligible PR, tested head, run/attempt, and success before selecting content. Validate safe extraction and recheck the static asset closure without executing PR code. Exercise wrong-revision or fork artifacts, missing metadata, path escapes, links, duplicates, disallowed files, and size limits in focused intake tests.
- [x] 2.3 Reconcile eligible PRs into a serialized, fast-forward snapshot with close/merge, manual and periodic triggers. Test overlapping updates, stale completions, an incomplete PR inventory, and a late build after close; unchanged snapshots must not redeploy, and failed candidates must not remove last good content or unrelated previews.
- [ ] 2.4 Deploy only verified `site/` snapshots from the preview repository, reject stale reruns, and update one bot-owned PR comment after checking the expected live revision. Test a failed deployment, an unchanged last-good revision, successful cleanup, and a retry of the latest snapshot. Run `actionlint` on both trusted workflows and document how reviewers distinguish live, stale and retired links.

## 3. End-to-end acceptance

- [ ] 3.1 With two disposable internal PRs (one draft), observe both Pages URLs, advance one revision, force a failed candidate, then close or merge one PR while its build is running. Confirm revision labels and PR links match the live output and cleanup does not change the other URL. Verify a fork still receives checks without a preview and preview jobs are not required for merge.
- [x] 3.2 In a disposable Chromium profile, load a production-shaped build and preview under separate paths on one origin. Play a preview drill and verify the shared-data warning, unchanged official worker scope, and no preview installation or offline readiness. Verify the official Pages URL and release permissions and trigger. Run `npm run check` and the focused release and preview browser checks after the final edits.

## Verification

- `actionlint`, `npm run check`, the release and publisher tests, and the same-origin Chromium preview test passed. The hosted sibling workflow is installed; the production Pages URL and `main`-only environment are unchanged.
- [#9](https://github.com/xaviergmail/keycraft/issues/9) tracks the preview-only App, credential scope proof, and live publication, retry, fork, and retirement checks. No preview deployment is enabled yet.
