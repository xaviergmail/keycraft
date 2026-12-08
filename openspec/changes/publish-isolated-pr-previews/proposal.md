# Proposal

## Why

Reviewers need a playable build of a pull request before merging it. Publishing that build through the official Pages deployment could replace the live site, and a second path on the production host would still share KeyCraft’s browser-local progress and voice data.

## What Changes

- Build previews for open, same-repository PRs targeting `main`, including drafts, only when the author and requesting actor have current write access or higher. The `main` workflow checks and builds the exact merge revision. Forks and other ineligible PRs get ordinary read-only checks only.
- Publish each preview at a stable `pr/<number>/` URL in the separate `xaviergmail/keycraft-previews` Pages repository. Report the live revision on the PR and label the page as a beta.
- Refresh that PR’s path after a verified update, keep its last good preview on failure, and remove it after close or merge without disturbing other open previews.
- Keep previews online-only. Publish the checked revision's verified recordings when it includes a cleared narration catalog, using the same renderer as production. Omit model inputs. The sibling Pages path shares browser storage with production; warn reviewers and recommend a separate browser profile.
- Keep the official Pages URL, `main`-only deployment, checks, release protection, and offline behavior unchanged. Preview jobs are not required merge or production-release gates.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pwa-release`: Distinguish official releases from independently deployed PR previews; specify preview permissions, revision reporting, and retirement.

## Impact

The read-only PR checks do not build previews. Two `main`-owned workflows admit and build contributor changes, then verify and publish their static output to the sibling Pages repository. A repository-scoped SSH deploy key replaces the GitHub App. Vite, the offline entry point, and the site verifier retain an explicit preview mode.
