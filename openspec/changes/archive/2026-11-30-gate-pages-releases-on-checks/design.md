# Design

## Context

The existing Pages workflow is triggered only by pushes to `main`. Its `build` job checks out `${{ github.sha }}`, installs from the lockfile, builds, verifies, stages, and uploads the artifact; the `deploy` job is separately protected by `needs: build` and the existing Pages environment permissions. There is no pull-request workflow, and the current `build` job does not run the repository's `check` or `test` scripts.

## Goals / Non-Goals

**Goals:**

- Make type and behavioral checks prerequisites for every main-revision Pages artifact.
- Give pull requests, including forks, the same Node 24 checks without Pages access or deployment credentials.
- Preserve the existing Pages URL/project path, verifier, checkout revision, staging directory, pinned action SHAs, deployment permissions, and serialized deployment behavior.
- Make failure propagation visible in the workflow graph so no failed gate can reach staging, upload, or deployment.

**Non-Goals:**

- Changing application code, npm scripts, dependencies, or the generated-site verifier.
- Publishing previews or deploying pull requests.
- Moving the Pages project, changing the `github-pages` environment, or broadening deployment permissions.
- Adding a browser-based release gate or exposing runner secrets to pull-request jobs.

## Decisions

1. **Keep Pages push-only and add a separate pull-request workflow.**
   `pages.yml` remains triggered only by `push` to `main`. A new workflow is triggered by plain `pull_request` (never `pull_request_target`) and has only read access needed to check out source and install dependencies. This makes fork runs non-privileged and guarantees they have no Pages artifact or deployment path.

2. **Gate the main Pages build in the same workflow.**
   Add a read-only `checks` job to `pages.yml` that checks out `${{ github.sha }}` with the existing pinned checkout action, sets up Node 24 with the existing pinned setup action, runs `npm ci`, `npm run check`, and `npm test`, and then make `build` depend on it. Keeping this job in the Pages workflow avoids trying to gate one workflow from an unrelated workflow's status and proves that the published run tested the exact push revision.

3. **Reuse the existing build and deployment chain.**
   Leave the build's cleanup, `npm ci`, build command, generated-site verifier, runner-temp staging directory, and pinned Pages artifact upload unchanged except for the new prerequisite. Keep `deploy: needs: build`, the existing Pages environment, `pages: write`/`id-token: write` permissions, project path, and `pages` concurrency group. GitHub Actions' default success behavior then skips build and deploy when `checks` fails, skips staging/upload when build or verification fails, and leaves the prior live site intact.

4. **Use the checked-in lockfile and minimum permissions in both workflows.**
   Both check paths use `npm ci` under Node 24 and `persist-credentials: false`. The main check job receives only `contents: read`; the pull-request workflow explicitly grants only `contents: read` and has no `pages`, `id-token`, environment, or deployment secret access. New action references use the same pinned SHAs already present in `pages.yml`.

## Risks / Trade-offs

- Main pushes install dependencies twice because jobs are isolated: once for checks and once for the existing build. This is deliberate so the build remains self-contained and its current staging behavior is not replaced by an untrusted cross-job artifact.
- A passing check job does not make a build or verifier failure publishable; the existing step order and `needs` chain continue to provide those later gates.
- Verification evidence is split by event graph. A failing PR-only workflow run proves only pull-request check reporting and permissions; it does not establish that the main Pages workflow skips `build`, staging/upload, or `deploy` after a failed `checks` job. Validate the main failure DAG separately with static workflow validation and/or a disposable non-production run of the main event graph. Observe a real positive Pages deployment only when an already-authorized passing release occurs; do not push a red `main` revision or deliberately deploy solely for verification.
