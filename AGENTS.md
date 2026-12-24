# dop-check

- **Premises:** before you change the call, the format, an exit code, the transport or an adapter, check the change against C1–C6 in [ADR-0001](docs/adr/0001-architecture.md) as [ADR-0002](docs/adr/0002-frameworks-intent-server.md) amends them; a change that amends a premise adds a new ADR under `docs/adr/`.
- **Terms:** use the terms in [CONTEXT.md](CONTEXT.md), one per concept.
- **Two folders:** `src/dop_check/runtime/runner/` runs beside the tests, on a target too, and imports only `node:` modules and itself; `src/dop_check/runtime/caller/` runs on the caller's machine and may import the runner.
- **Language:** code, comments, docs and commit messages are English.
- **Present tense:** describe `dop-check` as it behaves now; history and rationale belong in commit bodies and ADRs.
- **No project's words:** this repository is public. No name, path, task id or rule of a project that uses the package, in files and in commit messages alike.
- **Hermetic tests:** a test keeps run folders, caches and policies inside its own temporary folder.
- **Checks:** `npm ci && npm test && npm run typecheck && uv run pytest -q && uv run ruff check src tests && uv run mypy`. Commit form: [CONTRIBUTING.md](CONTRIBUTING.md).
