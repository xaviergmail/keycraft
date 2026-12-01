# Spec Delta

## ADDED Requirements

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
