# Terms

| Term | Meaning |
|---|---|
| **call** | One `dop check <kind> [args]`. |
| **kind** | What a call asks, by name: `test`, `related`, `e2e`, or a word of the project's rules. It is the route in `dop-burst`'s policy. |
| **rules** | The project's command that answers `plan` and `settle`. |
| **plan** | What a call runs, as the rules answer it. |
| **answer** | A plan that needs no run: an exit code and what to print. |
| **settlement** | What the rules make of an ended run: a stamp and lines. `dop-check` never reads a stamp's content. |
| **part** | A named piece of a run with a result of its own. |
| **body** | The process that runs the tests, here or on a target. |
| **caller** | The process on the caller's machine: it asks for the plan, starts `dop-burst` and settles. |
| **runner files** | The files that run beside the tests and travel to a target. |
| **adapter** | What `dop-check` knows of one tool a part runs: how it starts, counts, repeats a red and is recorded. |
| **reader** | What the digest reads of one framework's log and report. |
| **outcome** | How a framework's run ended, test by test, whatever its exit code says. |
| **intent** | What a call expects of its result: `red`, `regression` or `wip`, and the tests that have to be red. |
| **serve command** | The project's command that builds and starts the server its tests need, and says when it is up. |
| **run folder** | The folder a run leaves: `log.txt`, `run.json`, `handback.md`, reports. |
| **digest** | The short text a call prints in place of the log. |
| **isolated retry** | What a red test belongs to, its Vitest file or the Playwright test itself with those it kept from running, run once more, alone on one worker. |
| **target**, **slot**, **backend** | As in `dop-burst`. |
