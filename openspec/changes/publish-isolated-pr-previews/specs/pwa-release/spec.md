# Spec Delta

## MODIFIED Requirements

### Requirement: Deploy the exact tested main revision to Pages
On a push to `main`, CI SHALL build that revision and deploy only the successful artifact from the same run to the official site, using the existing GitHub Actions Pages environment. Do not deploy to the official site from tags, other branches, or pull requests. Serialize deployments, keep the previous site on build or upload failure, and expose the HTTPS deployment URL. Preserve the official Pages origin and project path unless a separate change approves a move.

#### Scenario: Build a source-only change and publish the checked output
- **WHEN** a source-only update is pushed to configured Pages on `main`
- **THEN** CI builds that commit without relying on tracked output; the resulting site, app assets, offline worker, and install entry all resolve under the Pages project path

#### Scenario: Failed or overlapping builds do not replace a healthy site
- **WHEN** a build or validation step fails, or another authorized main push arrives during deployment
- **THEN** the failed run does not deploy, and concurrent runs cannot overlap live deployments

### Requirement: Pull-request checks are read-only and non-publishing
Every pull request, including one opened from a fork, SHALL receive the Node 24 type and behavioral checks using the checked-in lockfile through a plain read-only `pull_request` workflow. It SHALL NOT build or stage a preview, upload a Pages deployment artifact, deploy either site, receive deployment credentials or runner secrets, or gain elevated permissions.

#### Scenario: Internal or fork pull request passes checks
- **WHEN** a pull request from the repository or a fork passes `npm run check` and `npm test`
- **THEN** the workflow reports check success without staging preview or release output, or deploying either site
- **AND** no deployment credentials or runner secrets are available to the pull-request run

#### Scenario: Pull request checks fail
- **WHEN** `npm run check` or `npm test` fails for an internal or fork pull request
- **THEN** the workflow reports failure without publishing an artifact or changing the protected live site

## ADDED Requirements

### Requirement: Publish checked pull request previews
An open same-repository PR targeting `main`, including a draft, SHALL be eligible for a preview only when its author and requester have current repository write access or higher. The preview build SHALL use the workflow file from `main` and check the exact approved merge revision. Publish only verified previews at stable PR-specific paths on the dedicated Pages site.

#### Scenario: Open an eligible PR
- **WHEN** an eligible PR’s exact tested revision passes checks, preview build, and site verification
- **THEN** publish its checked files at `pr/<number>/` and show a beta label and revision
- **AND** the PR links to that preview and identifies the checked revision once it is live

#### Scenario: A fork or non-contributor passes its checks
- **WHEN** an ordinary fork or ineligible contributor PR passes checks, including when a maintainer requests a fork preview
- **THEN** the PR has the ordinary check result but no preview build artifact or live preview link

#### Scenario: Preview workflow file changes in a pull request
- **WHEN** the PR changes its workflow files or a maintainer dispatches a preview from a branch other than `main`
- **THEN** only the `main` workflow can admit, build or publish the preview; the alternate workflow cannot supply a candidate or receive deployment credentials

### Requirement: Keep preview publication separate from production
Preview build jobs SHALL run separately from publishing, with read-only permissions and no environment secrets. A trusted `main` publisher SHALL consume only verified static output from a successful, eligible `main` preview build and SHALL NOT execute PR code. Use a write-enabled Git deploy key scoped to the sibling preview repository, without a GitHub App or production write/deployment authority. No preview job SHALL become a required production or merge gate.

#### Scenario: Unverified output reaches the publisher
- **WHEN** a build artifact has no verified matching run, fails site verification, or contains disallowed files
- **THEN** the publisher does not stage or publish that output
- **AND** the current official site and any last good preview remain usable

#### Scenario: Preview work overlaps a main release
- **WHEN** an independent preview build or publish runs or fails during a push to `main`
- **THEN** the official workflow deploys only its own checked artifact and is neither blocked nor replaced by preview work

### Requirement: Serve online-only previews on the approved Pages path
Previews SHALL use the separate `xaviergmail/keycraft-previews` Pages repository on the production origin. They SHALL disclose that browser data is shared and run online without registering a service worker, offering installation, or claiming offline readiness. Previews MAY serve the checked revision's verified, cleared narration catalog but SHALL NOT publish model inputs.

#### Scenario: Test a preview from a browser that uses production
- **GIVEN** the browser has production data and a worker scoped to `/keycraft/`
- **WHEN** a learner opens a preview under `/keycraft-previews/pr/<number>/`
- **THEN** the page warns about shared browser data, remains outside the official worker scope, and neither registers a worker nor offers offline installation

#### Scenario: Audition recorded narration before merging
- **WHEN** an eligible checked PR revision includes the prerecorded narration renderer
- **THEN** its preview renders and verifies its own complete catalog using the same release rules as production
- **AND** the reviewer can play and replay its recordings at the preview URL without merging or updating the official site

### Requirement: Reconcile preview revisions and retirement
Refresh only the PR’s own path with its verified revision. Failed or superseded work SHALL NOT replace a newer or last good preview, and its link SHALL NOT identify stale content as the current revision. After close or merge, retire the served path and PR link on successful cleanup publication without removing other open previews.

#### Scenario: Publish updates for two open PRs
- **WHEN** multiple eligible PRs build, or builds for the same PR finish out of order
- **THEN** each open PR retains its own preview and an older result cannot overwrite a newer published revision

#### Scenario: The next revision fails or is still running
- **WHEN** a newer PR revision has not produced a successfully deployed preview
- **THEN** the previous verified preview remains available and is identified as the last published revision, or no live link is shown if none exists

#### Scenario: Close or merge a PR while a build is running
- **WHEN** an eligible PR closes or merges before its in-flight build finishes
- **THEN** the next successful cleanup publication removes that PR’s preview path and retires its live link
- **AND** late work cannot recreate the closed preview or remove another open preview
