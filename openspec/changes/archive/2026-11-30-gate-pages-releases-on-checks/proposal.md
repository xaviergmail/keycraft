# Proposal

## Why

Issue [#4](https://github.com/xaviergmail/keycraft/issues/4) shows that the current Pages workflow can publish a build without running KeyCraft's type and behavioral checks. A regression can therefore reach the live PWA even when the existing build and generated-site verifier succeed.

## What Changes

- Run `npm run check` and `npm test` with Node 24 and the checked-in lockfile for pull requests, including forked pull requests, using a plain read-only `pull_request` workflow.
- Run those same checks against the exact `main` push revision before the Pages workflow can build, stage, upload, or deploy its artifact.
- Keep Pages publication push-only on `main`, retain the existing checkout SHA, generated-site verifier, staging directory, Pages project path, serialization, pinned actions, and deployment permissions.
- Keep deployment credentials and runner secrets limited to the existing deploy job; PR checks receive no deployment credentials, runner secrets, or elevated permissions.
- Do not change application code or package scripts, and do not add a browser-based release gate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pwa-release`

## Impact

The GitHub Actions workflow configuration gains a read-only pull-request check workflow and a pre-publication check gate for main pushes. The existing Pages build, artifact upload, deployment environment, and production URL remain the release path; no application APIs, runtime behavior, or npm scripts change.
