# Spec Delta

## ADDED Requirements

### Requirement: Build and verify the prerecorded narration catalog in CI
The checked official Pages build and eligible PR previews containing the narration renderer SHALL use the same render pipeline to produce playable Ogg Opus for each reachable spoken prompt in their own revision. Publish the verified clips and revision-bound index with the static site. Keep the audio payload outside the official service worker's mandatory precache. Ship neither synthesis tools nor model inputs. Require documented clearance and public attribution on both destinations.

#### Scenario: Stage the catalog for the exact tested revision
- **WHEN** a checked `main` release or eligible recorded-voice preview builds successfully
- **THEN** each reachable narration text in that revision resolves through the index to a matching clip within its own site path
- **AND** installed clients can fetch individual files without a synthesis service, and the core service worker does not precache the clips

#### Scenario: Refuse to publish a partial or mismatched catalog
- **WHEN** CI cannot render the voice or an indexed clip is missing, invalid, different from its indexed content, or outside the release path
- **THEN** fail preparation before upload and leave the previous release or preview usable
- **AND** stale, duplicate, or unindexed voice files are not staged as part of the new catalog

#### Scenario: Scope of approved Lessac recordings
- **WHEN** the pinned Lessac voice is used for educational, non-commercial KeyCraft
- **THEN** its generated clips can be served in verified releases and eligible PR previews for that use
- **AND** a change in voice or use requires renewed clearance before public distribution

#### Scenario: Voice distribution is not cleared
- **WHEN** the selected recording is not cleared for public distribution or required attribution is missing
- **THEN** do not publish that release or expose rendered clips in a public artifact
