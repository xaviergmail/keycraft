# Proposal

## Why

KeyCraft can keep showing the previous release after Pages has published a new one because the offline worker serves its verified cached shell until the learner finds and applies the update. Make that switch automatic at a safe moment without making startup network-dependent or discarding practice state.

## What Changes

- Keep the existing complete-release verification and cache-first offline launch. Discover updates without blocking practice.
- Apply a verified update once on a clean foreground launch or after the learner explicitly returns to Ready to play, provided the reload would not interrupt input, unsaved setup or progress, or voice-catalog preparation.
- Leave busy tabs and their loaded assets alone. Surface a keyboard-accessible update action near the practice routes when an automatic reload must wait.
- Preserve the last working release on a failed update and keep existing saves, voice caches, and install identity. No forced upgrade of already-loaded older clients.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `installable-web-app`: Define automatic update boundaries, a visible manual fallback, and tab-local reload behavior under the existing verified-release contract. The baseline is the deployed `installable-web-app` delta in `rebuild-keycraft-pwa`; sync that baseline before archiving this follow-up so both changes use the same main spec.

## Impact

- Offline update lifecycle in `src/offline.ts` and `tools/pwa.mjs`; app readiness and an update notice in `src/App.svelte`; release verification and browser QA.
- No new dependencies, network-first shell, score or save-schema changes, or deployment workflow changes. Older clients adopt the updater once via the existing Offline practice → Reload to update action, or by reopening after the verified waiting worker activates when the last old client closes. A normal refresh alone can still load the old shell.
