# Proposal

## Why

Reviewers need a playable build of a pull request before merging it. Publishing that build through the official Pages deployment could replace the live site, and a second path on the production host would still share KeyCraft’s browser-local progress and voice data.

## What Changes

- Automatically build previews for open, same-repository PRs targeting `main`, including drafts, only after the existing checks pass for the revision being built. Fork PRs retain read-only checks without publication.
- Publish each preview at a stable `pr/<number>/` URL in the separate `xaviergmail/keycraft-previews` Pages repository. Report the live revision on the PR and label the page as a beta.
- Refresh that PR’s path after a verified update, keep its last good preview on failure, and remove it after close or merge without disturbing other open previews.
- Keep previews online-only and omit generated narration and model inputs. The approved sibling Pages path shares browser storage with production; warn reviewers and recommend a separate browser profile.
- Keep the official Pages URL, `main`-only deployment, checks, release protection, and offline behavior unchanged. Preview jobs are not required merge or production-release gates.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pwa-release`: Distinguish official releases from independently deployed PR previews; specify preview permissions, revision reporting, and retirement.

## Impact

The read-only PR checks gain a preview build job. A separate trusted publisher and Pages repository handle delivery. Vite, the offline entry point, and the site verifier gain an explicit preview mode. Maintainer setup needs a GitHub App installed only on the preview repository.
