# ADR-0002: A second framework, a run's intent and its server

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-23 |
| **Amends** | [ADR-0001](0001-architecture.md): C1, C2 and C5 |

## Context

ADR-0001 was written with Vitest as the only framework the package starts.
Playwright differs in three ways that reach the premises: it repeats a single test and not a file, its tests are written before the code they test and have to be red then, and it needs a server that some projects build first.

## Decisions

**C5 reads: a framework is an adapter and a reader.**
What runs beside the tests asks the adapter under `runtime/runner/`: arguments, the units that run again, the outcome, the count, the record.
What the digest reads of a log and a report is a reader under `runtime/caller/`, because only the caller prints a digest and everything under `runner/` travels to every target.
The two registries, `adapters.mjs` and `digest-readers.mjs`, and the default rules are the only other files that hold a framework's name.
Two tests hold this: one searches the core for the names, one runs a made-up third framework through retry, progress, record and digest.

**An adapter answers with an outcome, not with an exit code.**
Each framework's report becomes one list of tests with their status and the unit that runs again.
The retry and the intent read that list alone, so both work for every framework.

**C2 gets a second case that is decided here: the intent of a call.**
A call can say which tests have to be red.
It ends with `0` when just those are red, and red when one of them is green, was skipped, is missing or when a file does not load.
Without `--intent red` or `--expect-red` the code of the tests is the code of the call, as before.
The record keeps the intent beside the outcome, so a project's rules can refuse a stamp to such a run.

**The project's server is a command, too.**
The package holds no build, no port and no way to ask a server whether it is up.
The project's command does all that and says in one line of JSON when the tests can start, in the version of the format of C1.
It is told the number of workers and may ask for fewer.
It stays for the isolated retries, while Playwright's own `webServer` starts again with each of them.
A run whose server fails has no result: its `outcome` is `error` and it is red under every intent.

**C1's last sentence reads: the package's own rules serve `test`, `related` and `e2e`.**

## Rejected

**An adapter chosen by the project as a module.**
It would be code of the project inside the caller, which C1 excludes, and it would have to travel to the target beside the checkout.

**A list of servers with ports in `dop-check.json`.**
One server for each worker, a build that is kept between runs and a server that takes fewer workers than there are each need a field of their own there; a command needs none.

## Consequences

- A project with rules of its own names the intent and the server in its plans; a script of its own (`adapter: null`) handles both itself.
- A new framework is an adapter, a reader and a line in each registry.
- The server's process group is ended with the run, so a process that leaves the group outlives it.
