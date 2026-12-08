# Tasks

## 1. Preview build and checks

- [x] 1.1 Add an explicit online-only preview build in Vite and the app shell. Keep relative assets, show PR and head revision, add `noindex`, and disable worker registration, offline status, and the install manifest. In the focused release/browser tests, serve the build below a realistic `pr/<number>/` path, play a drill, and confirm an ordinary production build still installs and goes offline.
- [x] 1.2 Verify the preview asset closure without relaxing production checks. Cover invalid or missing relative assets, out-of-scope paths, stray install files, model files, and raw sources in `tests/release.test.ts`. Document the local preview build and verify its output with the preview profile.
- [x] 1.3 Keep `checks.yml` read-only and non-publishing. Add a `main`-owned preview build that verifies current write access and same-repository PR identity before checkout. Check and build the exact approved merge SHA with read-only permissions, no environment secrets or shared cache, and stage a run-attempt artifact. Verify drafts are eligible, forks and non-contributors are not, and a failed check cannot stage a preview.

## 2. Protected preview publishing

- [x] 2.1 Configure the sibling Pages repository and `main`-restricted environments. Install a write-enabled SSH deploy key only on the sibling and verify that the source repository and the official Pages deploy are outside its authority. Document setup and rollback; refuse an unexpected destination.
- [x] 2.2 Use only the `main` workflows for authorization, build attestation, and publication. Verify the build's repository, workflow, branch, approved PR head and merge, successful job, run and attempt before accepting output. Keep the ZIP intake and static verification on trusted code without executing artifact contents.
- [x] 2.3 Reconcile eligible PRs into a serialized, fast-forward snapshot with close/merge, manual and periodic triggers. Test overlapping updates, stale completions, an incomplete PR inventory, and a late build after close; unchanged snapshots must not redeploy, and failed candidates must not remove last good content or unrelated previews.
- [x] 2.4 Deploy only verified `site/` snapshots from the preview repository, reject stale reruns, and update one bot-owned PR comment after checking the expected live revision. Test a failed deployment, an unchanged last-good revision, successful cleanup, and a retry of the latest snapshot. Run `actionlint` on both trusted workflows and document how reviewers distinguish live, stale and retired links.

## 3. End-to-end acceptance

- [ ] 3.1 Verify a live draft preview, overlapping contributor PRs, a rejected update, and cleanup without changing the other preview or promoting a PR to production. Verify a fork receives ordinary checks only and preview jobs are not required to merge.
- [x] 3.2 In a disposable Chromium profile, load a production-shaped build and preview under separate paths on one origin. Play a preview drill and verify the shared-data warning, unchanged official worker scope, and no preview installation or offline readiness. Verify the official Pages URL and release permissions and trigger. Run `npm run check` and the focused release and preview browser checks after the final edits.
- [x] 3.3 Use the shared render action in the trusted preview workflow. Verify exact catalog coverage in the build and the complete indexed-media closure in the trusted publisher. Play actual recordings on PR #11's public preview without merging, and confirm the official site is unchanged.

## Verification

- `actionlint`, `npm run check`, the release and publisher tests, and the same-origin Chromium preview test passed. The hosted sibling workflow is installed; the production Pages URL and `main`-only environment are unchanged.
- The dedicated SSH deploy key authenticated to `keycraft-previews`; GitHub denied a dry-run write to `keycraft`. Only the source `main`-restricted `preview-publish` environment holds the deployment key.
- Hosted draft builds used the `main` workflow and attested the exact merge SHA. The fork and non-contributor gates passed focused tests; no external fork fixture was available for the hosted check.
- In Chromium, a live PR #11 drill accepted the on-screen piano input. The beta warning, exact revision, missing install manifest, and separate production worker scope matched the contract. The [official Pages release](https://github.com/xaviergmail/keycraft/actions/runs/47716239834) passed separately.
- The [trusted build for PR #11](https://github.com/xaviergmail/keycraft/actions/runs/48021608973) rendered and verified 1,332 Lessac prompts (7,312,258 Opus bytes). Chromium fetched and replayed `Play C.` on the [served preview](https://xaviergmail.github.io/keycraft-previews/pr/11/), then accepted the note. The official site's release stamp remained `b783d408f388a7c3`.
- Disposable PR #12 [published a newer revision](https://github.com/xaviergmail/keycraft/actions/runs/47715340197), retained it after a [failed build with no artifact](https://github.com/xaviergmail/keycraft/actions/runs/47715550913), and returned 404 after [verified retirement](https://github.com/xaviergmail/keycraft/actions/runs/47716990646). PR #11's served revision did not change during those checks.
- A [non-main dispatch](https://github.com/xaviergmail/keycraft/actions/runs/47714390760) skipped both jobs and uploaded nothing. The sibling rejected a [stale deployment retry](https://github.com/xaviergmail/keycraft-previews/actions/runs/47713317214/attempts/2) and [redeployed the current snapshot](https://github.com/xaviergmail/keycraft-previews/actions/runs/47715438299/attempts/2).
- [#9](https://github.com/xaviergmail/keycraft/issues/9) records the workflow-scoped close-event policy, hosted lifecycle evidence, and outstanding external-fork CI rehearsal.
