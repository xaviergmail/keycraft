# pwa-release Specification

## Purpose

Build and publish the complete rebuilt static PWA to GitHub Pages without risking a partial release or changing the existing Pages URL. At rebuild cutover, this replaces the legacy Python/four-file packaging contract; the legacy release remains described by its historical change.

## Requirements

### Requirement: Build one complete static release
The rebuild SHALL produce a self-contained site artifact from a clean source checkout. Include its HTML, current JS/CSS and workers, the manifest, icons, and offline asset closure. Keep local asset references valid under `/keycraft/` and at the standalone root. Do not package raw sources, stale build hashes, private files, or mandatory neural model downloads.

#### Scenario: Missing an offline or runtime asset fails preparation
- **WHEN** the build manifest, worker, or offline manifest refers to a missing or out-of-scope local asset
- **THEN** fail artifact preparation before upload rather than omit that file or fall back to an old build
- **AND** a stale asset left in a developer checkout cannot leak into the newly built release

### Requirement: Deploy the exact tested main revision to Pages
On a push to `main`, CI SHALL build that revision and deploy only the successful artifact from the same run, using the existing GitHub Actions Pages environment. Do not deploy from tags, other branches, or pull requests. Serialize deployments, keep the previous site on build or upload failure, and expose the HTTPS deployment URL. A release SHALL preserve the Pages origin and project path unless a separate change approves a move.

#### Scenario: Build a source-only change and publish the checked output
- **WHEN** a source-only update is pushed to configured Pages on `main`
- **THEN** CI builds that commit without relying on tracked output; the resulting site, app assets, offline worker, and install entry all resolve under the Pages project path

#### Scenario: Failed or overlapping builds do not replace a healthy site
- **WHEN** a build or validation step fails, or another authorized main push arrives during deployment
- **THEN** the failed run does not deploy, and concurrent runs cannot overlap live deployments

### Requirement: Main releases are gated by revision checks
For every push to `main`, the release process SHALL run `npm run check` and `npm test` with Node 24 and the checked-in lockfile against that push's exact revision before any Pages artifact is staged or published. Build, generated-site verification, staging, upload, and deployment SHALL remain downstream of all required checks.

#### Scenario: Successful main revision is published
- **WHEN** the exact pushed `main` revision passes the type check, behavioral tests, build, and generated-site verifier
- **THEN** the workflow stages and uploads only the artifact produced from that revision and may deploy it through the existing GitHub Pages path
- **AND** the existing Pages project path, verifier, serialization, and protected live site are preserved

#### Scenario: A required main check or release step fails
- **WHEN** the type check, behavioral tests, build, or generated-site verifier fails for a `main` revision
- **THEN** the workflow does not stage, upload, or deploy an artifact from that revision
- **AND** the previously deployed site remains live

### Requirement: Pull-request checks are read-only and non-publishing
Every pull request, including one opened from a fork, SHALL receive the Node 24 type and behavioral checks using the checked-in lockfile through a plain read-only `pull_request` workflow. Pull-request checks SHALL not publish a Pages artifact, deploy to the live site, receive deployment credentials or runner secrets, or gain elevated permissions.

#### Scenario: Internal or fork pull request passes checks
- **WHEN** a pull request from the repository or a fork passes `npm run check` and `npm test`
- **THEN** the workflow reports success without staging, uploading, or deploying a Pages artifact
- **AND** no deployment credential is available to the pull-request run
- **AND** no runner secret is available to the pull-request run

#### Scenario: Pull request checks fail
- **WHEN** `npm run check` or `npm test` fails for an internal or fork pull request
- **THEN** the workflow reports failure without publishing an artifact or changing the protected live site
