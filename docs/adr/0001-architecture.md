# ADR-0001: dop-check — architecture and premises

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-23 |
| **Package** | `dop-check` · CLI `dop-check` / `dop check` (*Deterministic Orchestration Platform*) |

## Context

`dop-burst` runs any command here or on a cloud target and returns its exit code.
It knows nothing of test frameworks, and its ADR-0001 keeps reporters and stamp rules out of it.
What a test run needs beside that was written once inside one project: a short digest of the reds, the isolated retry of a red file, the progress of a run, the worker count, a run folder.
`dop-check` is that part as a package of its own, so every project with a test suite has it.

The name is the author's: *check* is what a caller asks for, *test* would read as the tests of dop itself.
The package has a repo of its own beside `flow`, `burst` and `yard`, because it follows the pace of the test frameworks and not that of `dop-burst`.

## The line

**`dop-burst`** owns where a command runs, its queue, its cost and its transport.
**`dop-check`** owns what holds for every test run: the call, the adapter of the framework, the retry, the progress, the digest, the run folder and the verdict over the parts of a run.
**The project's rules** own what is asked of whom: which tests a kind of run takes, what else runs in it, and what a green run permits.

## Premises

A change that breaks or amends a premise needs a new ADR under `docs/adr/`.

**C1. The rules are a command.**
A project names a command that answers `plan` and `settle` in JSON.
It is no plugin that `dop-check` loads: a machine has one version of `dop-check`, and every worktree its own rules.
The JSON carries a version, and a side that reads another one stops.
[The rules of a project](../rules.md) describes both answers.
Without a command the package's own rules serve `test` and `related`.

**C2. Exit codes pass unchanged.**
The code of the tests is the code of the call.
`76` (no workers in time), `78` (no verdict) and `79` (cancelled) keep the meaning they have in `dop-burst`.
One case is decided here, for every project alike: a run that `dop-burst` calls green is not green when a part of it was red (`1`), when a part did not run or when the rules could not settle it (`78`).
`settle` returns no exit code.

**C3. Nothing runs without a plan.**
When the rules' command fails, the call ends with `78` and starts nothing.

**C4. What runs beside the tests travels with the run.**
The files under `runtime/runner/` go to a target packed into one environment variable of the task and are unpacked outside the checkout.
The checkout stays as `dop-burst` sent it, so its tree check holds.
They are no npm package: an update would change the project's lockfile, which many projects test as a change of everything.
Linux takes 128 KiB for one variable; a test holds the packed size below it.

**C5. A framework is an adapter.**
Everything that names a framework is in its adapter under `runtime/runner/`.
The core asks the adapter for the arguments that count a run and for the command that repeats one red file, and has no branch on a framework's name.

**C6. No project's words.**
The package holds no name, path or rule of a project that uses it.

## Decisions

**The runtime is JavaScript, the package is Python.**
Whatever sits inside Vitest or Playwright is JavaScript in any case.
The caller side is JavaScript too, because it existed: 8,000 lines that import only `node:` modules, compared over 133 calls with the version they came from.
A port to Python would be a second implementation without that evidence.
The Python part finds Node and hands over the process with `exec`, so signals and exit codes need no translation.
The price is Node on the machine, which a project with these frameworks has.

**The project pins the version.**
`dop-check.json` names the version the project was tested with.
Another installed version ends the call before anything runs and names both.

**The environment is a contract too.**
A project's test config may read the variables listed in [The rules of a project](../rules.md#environment); every other `DOP_CHECK_*` variable is internal.

**Taking over an earlier verdict is the rules' business.**
Whether an earlier run answers for this one depends on what a green run permits, so `plan` answers it.
So does the choice of a commit to test instead of the checkout.

## Consequences

- A project with Vitest and nothing else calls `dop check test` and `dop check related` without a file of its own.
- A run on GitHub Actions gets the same files through the pinned version of the package.
- An older worktree with another pin needs that version installed; the machine holds one at a time.
