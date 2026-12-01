# Tasks

## 1. Gate the Pages release on main-revision checks

- [x] 1.1 Add a read-only `checks` job to `.github/workflows/pages.yml` that checks out `${{ github.sha }}` with the existing pinned checkout action, sets up Node 24 with the existing pinned setup action, runs `npm ci`, `npm run check`, and `npm test`, and verify the job uses only `contents: read` and the checked-in lockfile.
- [x] 1.2 Make the existing Pages `build` job depend on the successful `checks` job, preserve its cleanup, build, generated-site verifier, staging directory, and pinned artifact upload, and verify a failed check skips every downstream build/stage/upload step.
- [x] 1.3 Preserve the existing `deploy` dependency, Pages project path, `github-pages` environment, `pages: write`/`id-token: write` deployment permissions, checkout SHA, and `pages` concurrency group, and verify a failed build, upload, or verifier cannot start deployment or replace the previously live site.

## 2. Add non-privileged pull-request checks

- [x] 2.1 Create a separate pull-request workflow triggered only by `pull_request` (not `pull_request_target`) that uses the pinned checkout/setup actions, Node 24, `npm ci`, `npm run check`, and `npm test`, and verify it runs for repository and fork pull requests without a Pages publication path.
- [x] 2.2 Scope the pull-request workflow to read-only repository access with no Pages permission, OIDC permission, deployment environment, deployment secret, or runner secret, and verify a passing or failing PR can report checks but cannot stage, upload, or deploy an artifact; do not treat this PR-only result as evidence that the main Pages workflow skips those steps.

## 3. Verify the guarded release behavior safely

- [x] 3.1 Validate the main failure DAG independently of PR-only runs using static workflow validation and/or a disposable non-production execution of the main event graph: verify a failed `checks` path skips `build`, staging, artifact upload, and `deploy`, and that a failed build, verifier, or upload cannot start deployment; do not push a red commit to `main`.
- [x] 3.2 If an already-authorized passing release occurs through normal operations, observe the real positive deployment: verify the exact pushed SHA passes checks before build and verifier, only that run's artifact is published, and the existing protected Pages URL/path remains; do not create a push or deployment for this observation.
- [x] 3.3 Review the final diff and workflow configuration to verify all action references remain pinned, Pages stays push-only, deployment credentials remain limited to `deploy`, no extra release gate or event trigger was introduced, and no application code, npm script, or package-lock change was introduced.
 
## 4. Document the publish/check flow
 
- [x] 4.1 Update the existing README publish/check steps to describe pull-request checks, the main checks-before-Pages release ordering, and the scoped verification evidence without adding a release gate or requiring a verification deployment.

Local verification: actionlint, static event/permissions/failure-graph checks, and the Node 24 `npm ci`, `npm run check`, `npm test` (79 passing), build and release verifier passed. No production or fork PR run was triggered to verify this change; the authorized combined release supplies the live main-path observation.
