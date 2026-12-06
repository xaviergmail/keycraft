# Spec Delta

## ADDED Requirements

### Requirement: Build and verify the prerecorded narration catalog in CI
The checked `main` Pages build SHALL render each reachable spoken prompt to a playable Ogg Opus clip. Publish the verified catalog and its release-bound index in the same static artifact, with clips outside the mandatory precache. Ship neither synthesis tools nor model inputs. Require documented clearance for the actual use and include public attribution.

#### Scenario: Stage the catalog for the exact tested revision
- **WHEN** a checked `main` revision builds successfully
- **THEN** each reachable narration text in that revision resolves through the index to a matching clip within the site path, at the standalone root and under `/keycraft/`
- **AND** installed clients can fetch individual files without a synthesis service, and the core service worker does not precache the clips

#### Scenario: Refuse to publish a partial or mismatched catalog
- **WHEN** CI cannot render the voice or an indexed clip is missing, invalid, different from its indexed content, or outside the release path
- **THEN** fail release preparation before upload and leave the previously deployed site usable
- **AND** stale, duplicate, or unindexed voice files are not staged as part of the new catalog

#### Scenario: Scope of approved Lessac recordings
- **WHEN** the pinned Lessac voice is used for educational, non-commercial KeyCraft
- **THEN** its generated clips can be staged in a verified `main` release, never a PR preview
- **AND** a change in voice or use requires renewed clearance before public distribution

#### Scenario: Voice distribution is not cleared
- **WHEN** the selected recording is not cleared for public distribution or required attribution is missing
- **THEN** do not publish that release or expose rendered clips in a public artifact
