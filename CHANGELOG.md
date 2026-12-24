# Changelog

During `0.x`, a minor version may break the format of the rules, `dop-check.json` and the environment a project reads; each such change is noted here with what to do.

## [Unreleased]

### Added

- `dop check <kind>` runs a project's tests through `dop-burst` and leaves a run folder.
- `test` and `related` serve a project with Vitest and `e2e` one with Playwright, without a file of its own; `dop-check.json` names the rules of any other.
- `--intent` and `--expect-red` say which tests have to be red, and hold the run against it.
- `serve` in `dop-check.json` or in a plan names the command that starts the server of a run's tests.
- `DOP_CHECK_RUNNER_DIR` tells a project's own body where `for-bodies.mjs` lies, its one way to the retry, the notes and the stall guard.
