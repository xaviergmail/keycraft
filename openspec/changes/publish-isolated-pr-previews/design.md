# Design

## Context

`.github/workflows/pages.yml` builds exact `main` pushes, uses a serialized `pages` group, and deploys to the protected `github-pages` environment. `.github/workflows/checks.yml` runs the Node 24 checks on GitHub’s PR merge revision with a read-only token. Vite already emits relative assets. The service-worker cache names include the deployment path, but IndexedDB and localStorage for progress and voice are shared across all paths on an origin.

## Goals / Non-Goals

**Goals:** Publish the checked PR build without adding a path from PR code to production deployment permissions. Keep a stable link for each open review and make the checked revision visible.

**Non-Goals:** Preview offline installation, isolation of browser storage, public builds of fork PRs, or changing the production deployment trigger, path, or permissions.

## Decisions

### Use a dedicated Pages repository on the existing host

Publish from `xaviergmail/keycraft-previews` at `https://xaviergmail.github.io/keycraft-previews/pr/<number>/`. Keep the official repository, `/keycraft/` path, and deployment environment separate. Require the exact preview destination; do not let PR metadata or the artifact select another host, repository, or path.

[Pages supports one site per repository](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages). This sibling project site leaves production deployment independent. It intentionally shares the production browser origin, so the preview is not a browser security boundary.

### Authorize and build in the default-branch workflow

`checks.yml` stays a read-only check for all PRs. `build-previews.yml` runs from `main` after those checks or by a maintainer's manual dispatch on `main`. Before checking out any PR code, read GitHub's current PR metadata and collaborator permissions. Require an open PR authored in the source repository and targeting `main`, and current write-equivalent access for the PR author and the original/requesting actors. Prior authorship or GitHub's historical `CONTRIBUTOR` association is not enough. Deny forks without staging an artifact.

On a separate hosted runner, check out the authorized merge SHA with persisted credentials disabled. Rerun the checks on that exact merge revision so the preview does not depend on a PR-authored check workflow, and do not read or save Actions caches or pass environment secrets. Record the approved PR number and full head and merge SHAs in the trusted build job name and the short-retention artifact. Publish steps never run on the build runner.

Add an explicit Vite preview mode that retains relative assets, labels the PR and revision, warns about shared production data, and disables installation and the offline worker. For a checked revision with a narration renderer, use the same render action and public clearance record as the official Pages build; require its complete catalog before upload. A revision without the renderer can still preview without recorded audio. The trusted publisher verifies only the static index and referenced clips, without loading PR catalog code. No model inputs, raw sources, or installable PWA assets are staged.

### Separate publishing credentials from PR artifacts

A trusted `main` workflow reconciles on completion of `build-previews.yml` and after an internal PR to `main` closes or merges. The close trigger is metadata-only `pull_request_target`. On the public source repository, allow it through an Actions event policy scoped to `.github/workflows/publish-previews.yml`, not a repository-wide exception. Check out `refs/heads/main` explicitly, not a ref from event data. Provide a manual reconcile and a daily sweep for missed events or retargeted PRs.

Query GitHub for currently eligible PRs and their default-branch preview runs. Verify the repository, workflow ID, `main` ref, event, run and attempt, and the successful job stamped with the approved head and merge. Match the artifact metadata to that job and recheck the current merge and contributor eligibility before replacing the site. Constrain extracted size and file count, reject links, path escapes, duplicate entries and unexpected files, and verify the static closure with the standalone `main` verifier. Do not install dependencies from PR output or execute artifact scripts.

Only the trusted publisher uses the write-enabled SSH deploy key installed on `xaviergmail/keycraft-previews`, stored in the source's `main`-only `preview-publish` environment. The key grants Git access to the sibling repository, not source Git/API access or access to its Pages environment. The publisher changes only `site/`; the sibling's `main` Pages workflow packages it independently. The source Actions token only reads source evidence and updates status comments.

### Reconcile whole snapshots; report what actually deployed

Keep the latest verified content per PR in `site/pr/<number>/` with publisher-written source revision and run metadata. Serialize preview content updates, load the current snapshot after taking the lock, and reconcile against a complete, paginated PR inventory. Recheck eligibility and head before replacing a directory. Reject regressions to older accepted run numbers, keep last good content if a newer candidate fails, and remove paths that are no longer eligible. Treat incomplete GitHub responses as failure, not as an empty inventory. Push only changed snapshots, as fast-forwards, so a lost or coalesced wake-up is not a lost incremental edit.

Serialize the target site’s deployments separately, rejecting stale snapshot reruns against its current publish ref. Poll the served HTTPS manifest for the expected snapshot digest and check each page's revision stamp before linking to it in the bot-owned PR comment. Do not rely on the sibling's unauthenticated GitHub API quota. On failure show the last live revision as such; mark a link retired only after cleanup has deployed. A failed upload or deployment leaves the previous site live. A maintainer can rerun deployment from the current verified snapshot without rebuilding every PR.

## Risks / Trade-offs

- **Public beta builds:** Same-origin code can read or change production saves, voice data, caches, and worker registrations. Only same-repository PRs by current write contributors are eligible. Use a disposable browser profile to keep personal progress separate. Structural verification does not sandbox the beta code.
- **Single-site replacement:** GitHub Pages replaces the entire preview site on deployment. Retain one live version per open PR and enforce per-preview and total size budgets below the [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Removing a path does not erase public Git history or copies already downloaded.
- **No offline previews:** Reviewers can test the app online. Keep the existing disposable production-build harness for install, offline reload, and safe updates rather than making a closed PR’s cached worker linger.

## Migration Plan

Configure the sibling Pages repository, `main`-restricted environments and sibling-only write deploy key before enabling the publisher. Prove publication and cleanup with two disposable contributor PRs, and verify worker scope and the shared-data warning in a disposable browser profile. To roll back, disable previews, revoke the deploy key and retire the sibling site independently.
