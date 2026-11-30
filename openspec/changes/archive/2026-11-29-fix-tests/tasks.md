# Tasks

## 1. Restore storage regression coverage

- [x] 1.1 Copy the synthetic `legacy-progress-v1.json` and `legacy-progress-v2.json` from `openspec/changes/archive/2026-11-29-rebuild-keycraft-pwa/fixtures/` into `tests/fixtures/`. Update the `tests/storage.test.ts` loader to resolve `./fixtures/` relative to `import.meta.url`, with no archive lookup or fallback. Confirm both copies are byte-identical to the originals and run `node --test tests/storage.test.ts`; all existing assertions, including the four formerly blocked cases, must pass unchanged.
- [x] 1.2 Update the Testing & QA guidance in `AGENTS.md` to point automated legacy-save tests to `tests/fixtures/` and identify archived `acceptance.json` as historical manual QA evidence. Verify the documented files exist and no test lookup depends on an OpenSpec change path.
