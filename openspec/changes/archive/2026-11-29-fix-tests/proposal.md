# Proposal

## Why

Archiving `rebuild-keycraft-pwa` moved the two legacy save fixtures out of the path hard-coded in `tests/storage.test.ts`. Four migration tests now fail while loading fixtures, before they can check migration behavior.

## What Changes

- Give the storage tests stable, test-owned copies of the existing synthetic v1 and v2 saves, independent of OpenSpec change and archive paths.
- Point the existing fixture loader at those copies without changing the payloads or assertions.
- Update the repository QA guidance to distinguish automated test inputs from the archived manual acceptance fixture.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This restores test coverage for `local-progress` without changing its requirements.

## Impact

`tests/storage.test.ts`, `tests/fixtures/`, and the fixture guidance in `AGENTS.md`. No changes to app code, persisted data, export behavior, or release tooling. The archived rebuild stays intact.
