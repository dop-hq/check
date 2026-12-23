# Contributing to dop-check

Read [AGENTS.md](AGENTS.md) and the premises in [ADR-0001](docs/adr/0001-architecture.md) first.

```bash
uv sync && npm ci
npm test && npm run typecheck
uv run pytest -q && uv run ruff check src tests && uv run mypy
```

`npm test` runs the tests of the runtime, `pytest` those of the package and its wheel.
Work test-first: add a failing test for the missing behaviour, then the change that makes it pass.

A commit has a subject of at most 72 characters in the imperative mood and a body that says what changed, why, and what it means for a project that uses the package.
