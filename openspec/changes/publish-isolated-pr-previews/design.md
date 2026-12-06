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

### Build in the read-only PR workflow

Add a preview build job downstream of `checks`, eligible only for same-repository PRs targeting `main`, including drafts. Both jobs check out the same `github.sha` PR merge snapshot with persisted credentials disabled. Record the PR head separately from the tested merge SHA: they are not interchangeable. Build with the checked-in lockfile and upload a short-retention ordinary Actions artifact, not a Pages deployment artifact.

Add an explicit Vite preview build mode that keeps `base: './'`, labels the page with the PR number and revision, warns about shared production data, and disables the offline bootstrap and install manifest. Include `noindex` and verify the build under the nested preview path. Use a strict preview file inventory without relaxing default production verification. The artifact is only the verified site plus transport metadata, not raw sources, installable PWA assets, generated narration files, or model inputs. Previews use the local no-catalog mode and do not trigger narration rendering.

### Separate publishing credentials from PR artifacts

A trusted KeyCraft `main` workflow reconciles after `checks.yml` completes and after a PR to `main` closes or merges. The close trigger is metadata-only `pull_request_target`; neither it nor the `workflow_run` job checks out a PR revision. Provide a manual reconcile and a daily sweep for missed events or retargeted PRs.

Query GitHub for open PRs and their checked runs. Verify source repository, workflow ID, event, associated PR and base, head SHA, successful checks/build, and artifact run and attempt. Select the fixed artifact name for that attempt; never derive paths, commands, or destinations from an artifact, branch name, or PR text. Treat bytes as untrusted: constrain extracted size and file count, reject links, path escapes, duplicate entries and unexpected files, and verify the static asset closure with the trusted verifier. Do not import PR caches, execute artifact scripts, or install dependencies from them.

Only the trusted publisher can mint a short-lived GitHub App token, using a `main`-restricted environment. Install the App on the preview repository only; grant permission to write its site content and read its deployment results, not to change workflows or access production. A trusted workflow in the preview repository packages `site/` from its exact `main` push and uses that repository’s own Pages environment. [App-token pushes can trigger workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow); the default Actions token cannot serve as this cross-repository credential.

### Reconcile whole snapshots; report what actually deployed

Keep the latest verified content per PR in `site/pr/<number>/` with publisher-written source revision and run metadata. Serialize preview content updates, load the current snapshot after taking the lock, and reconcile against a complete, paginated PR inventory. Recheck eligibility and head before replacing a directory. Reject regressions to older accepted run numbers, keep last good content if a newer candidate fails, and remove paths that are no longer eligible. Treat incomplete GitHub responses as failure, not as an empty inventory. Push only changed snapshots, as fast-forwards, so a lost or coalesced wake-up is not a lost incremental edit.

Serialize the target site’s deployments separately, rejecting stale snapshot reruns against its current publish ref. Verify the expected snapshot’s deployment and served revision before publishing or updating one bot-owned PR comment. On failure show the last live revision as such; mark a link retired only after cleanup has deployed. A failed upload or deployment leaves the previous site live. A maintainer can rerun deployment from the current verified snapshot without rebuilding every PR.

## Risks / Trade-offs

- **Public beta builds:** Same-origin code can read or change production saves, voice data, caches, and worker registrations. Only trusted repository branches are eligible. Use a disposable browser profile to keep personal progress separate. The publisher's structural checks protect the deployment pipeline; they do not sandbox the beta code.
- **Single-site replacement:** GitHub Pages replaces the entire preview site on deployment. Retain one live version per open PR and enforce per-preview and total size budgets below the [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits). Removing a path does not erase public Git history or copies already downloaded.
- **No offline previews:** Reviewers can test the app online. Keep the existing disposable production-build harness for install, offline reload, and safe updates rather than making a closed PR’s cached worker linger.

## Migration Plan

Configure the sibling Pages repository, `main`-restricted environments and preview-only App before enabling the publisher. Prove publication and cleanup with two disposable internal PRs, and use a disposable browser profile to verify worker scope and the shared-data warning. To roll back, disable the preview publisher, revoke its token and retire the sibling site independently.
