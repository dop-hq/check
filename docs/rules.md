# The rules of a project

A project's rules say what a kind of run is and what its end means.
They are a command of the checkout, so every worktree has its own.
A project that names none gets the package's rules: `test` and `related` for Vitest, `e2e` for Playwright.

## Naming them

`dop-check.json` lies in the project's folder:

```json
{
  "version": "0.1.0",
  "rules": ["node", "./tools/rules.mjs"]
}
```

| Key | Meaning |
|---|---|
| `version` | The `dop-check` the project was tested with; another installed one ends the call with `78`. |
| `rules` | The command, one text for each word; a word that starts with `./` is a file named from this folder. |

Both keys are optional, and an unknown one ends the call with `78`.

## The two calls

The command runs in the caller's folder and prints one JSON object on stdout.

| Call | Stdin | Prints |
|---|---|---|
| `<rules> plan <kind> [args]` | nothing | a `RunPlan`, or an `Answer` when nothing has to run |
| `<rules> settle` | a `Result` | a `Settlement` |

`plan` exits `64` with a line on stderr for a call it cannot read, and `dop check` ends with `64` too.
Any other failure of `plan` ends the call with `78`, and nothing starts.
`settle` runs once a run has ended, here or on a target.
When it fails, a green run from a target ends with `78`, because nothing says what it proves; a red run stays red, and a run here keeps its code.

## The format

Every object carries `version`, which is `2`; a side that reads another one stops.
A field that is added leaves the version as it is.
A field that is renamed or removed, or that changes its meaning, raises it.
`src/dop_check/runtime/runner/run-format.mjs` holds the types.

### RunPlan

| Field | Meaning |
|---|---|
| `kind` | The kind, which is the route in `dop-burst`'s policy. |
| `label` | The run's name in `dop burst --status`. |
| `call` | The call as a reader would type it. |
| `task` | The task it names, or `null`. |
| `cwd` | The folder the body starts in here, absolute. |
| `project` | The folder it starts in on a target, relative to the checkout's root; empty for the root. |
| `argv` | The body: a script relative to the root, and its arguments. |
| `sentArgv` | The body a target runs, or `null` when none may run it. |
| `adapter` | `vitest` or `playwright` when the script is that framework's own; `null` for a script of the project's own, which counts and retries by itself. |
| `configured` | The framework's config reads [the environment](#environment) itself, so no reporter, no output folder and no worker count is added to its command. |
| `wrap` | `here` and `there`: whether the body is wrapped to leave a `run.json`. |
| `intent` | Optional: what the call expects of its result, or `null`. |
| `serve` | Optional: the command that gets the tests their server ([serve.md](serve.md)), or `null`; it needs an `adapter`. |
| `files` | The files it runs, or `null` when it does not name them. |
| `routeCount` | The number of files its route is weighed by, or `null`. |
| `size` | What its workers follow from: `count`, `wide`, `below`, and the policy's worker keys `small` and `large`. |
| `shortCall` | It is a short run, which waits for workers for a short time only. |
| `budgetMs` | The longest it lives once it holds its workers. |
| `commit` | The commit it tests in place of the checkout, or `null`. |
| `fresh` | It runs although an ended run over the same content would answer. |
| `takesParts` | The body takes `--parts <name>,…` before its `--`. |
| `partsMayStay` | The policy may keep some parts here while the others run on a target. |
| `parts` | Its parts, in the order a record lists them. |
| `lanes` | The lane of a Vitest project's files by the start of the project's name; `unit` for the rest. |
| `notices` | Lines the digest repeats at its head. |

An `intent` has a `name` (`red`, `wip`, `regression` or `null`) and `expectRed`, a list of `<part of a file>::<part of a name>`.
It needs an `adapter`, whose outcome the run is held against; a script of the project's own judges its tests itself.
`record.intent_check` in the `Result` says how the run kept to it, so the rules can refuse a stamp to a run that was green because its tests were red.

A part has a `name`, an `adapter` (`vitest`, `playwright` or `turbo`), a `lane` and `certain`, which says whether the lane is known before the run starts.
`task`, `skip`, `total` and `env` are optional.

### Answer

`answer` holds the `exit` code and what the call prints on `out` and `err`.

### Result

| Field | Meaning |
|---|---|
| `plan` | The plan the run started from. |
| `root`, `folder` | The checkout's root and the run folder. |
| `at` | `here` or `target`. |
| `code` | The exit code of the whole run. |
| `parts` | The parts of a run from a target with their `result`: `green`, `red`, `skipped` or `not-run`. |
| `before` | The checkout when the run was asked for: `head`, and whether it was `clean`. |
| `sameTree` | The target tested the tree the checkout holds now. |
| `otherTree` | The target tested another one. |
| `localWait` | The code belongs to a part kept here that got no workers in time. |
| `record` | The `run.json` the body left, or `null`. |

### Settlement

| Field | Meaning |
|---|---|
| `stamp` | An object for the `stamp` of `run.json`, which `dop-check` never reads, or `null`. |
| `log` | Lines for the run's log. |
| `digest` | Lines for the digest, under its result. |

A settlement has no exit code: [C2](adr/0001-architecture.md#premises) decides that for every project alike.

## Environment

A project's test config and its own bodies may read these variables.
Every other `DOP_CHECK_*` variable is internal.

| Variable | Meaning |
|---|---|
| `DOP_CHECK_RUN_DIR` | The run folder, where a report is kept; unset with `--log`, which leaves none. |
| `DOP_CHECK_PROGRESS_FILE` | The file the counting reporter writes; it is unset when nobody counts. |
| `DOP_CHECK_VITEST_OUTCOME` | The file the outcome reporter writes for the isolated retry. |
| `DOP_CHECK_VITEST_MAX_WORKERS` | The number of workers the run was granted. |
| `DOP_CHECK_PLAYWRIGHT_OUTCOME` | The file of Playwright's JSON report, which the isolated retry reads; `PLAYWRIGHT_JSON_OUTPUT_FILE` names the same one. |
| `DOP_CHECK_PLAYWRIGHT_WORKERS` | The number of workers a run of Playwright itself was granted. |
| `DOP_CHECK_NO_STAMP` | `1` on a target, whose body must write no stamp. |
| `DOP_CHECK_RUNNER_DIR` | The folder of the package's files beside the tests, here and on a target ([a body of the project's own](#a-body-of-the-projects-own)). |
| `DOP_CHECK_CHROME` | The path of the browser installed on a target, for a Playwright config. |

A person or a machine sets these:

| Variable | Meaning |
|---|---|
| `DOP_CHECK_RUNS_DIR` | Where run folders lie; by default `~/dop-check-runs`. |
| `DOP_CHECK_FLAKY_LEDGER` | The list of tests that were green only alone; by default a file beside the run folders. |
| `DOP_CHECK_DIRECT` | `1` starts the body without `dop-burst`, as `CI` does; `0` keeps `dop-burst` on CI. |
| `DOP_CHECK_NO_RETRY` | `1` gives a red file or test no isolated retry, as `CI` does; `0` gives it one on CI. |
| `DOP_CHECK_DEDICATED_RUNNER` | `1` on a machine that runs this one run alone: the framework gets a worker for each cpu, as far as the memory carries them. |

`DOP_BURST=0` keeps a run on this machine, as everywhere in `dop-burst`.

## A body of the project's own

A script with the adapter `null` starts its tests itself, and may take the rest from the package.
It imports one module, by the variable that says where the files lie on this machine:

```js
const { FILES, retryOutcome } = await import(
  join(process.env.DOP_CHECK_RUNNER_DIR, "for-bodies.mjs")
);
```

| Export | What it does |
|---|---|
| `retryOutcome` | Gives the reds of an outcome file their isolated retry and writes the flaky ledger. |
| `FILES` | The paths of the two Vitest reporters, of `retry` (a framework with its isolated retry as one command) and of `withMeta` (a command that leaves a `run.json`). |
| `notePart`, `noteStamp`, `SCOPE_FILE` | What the body leaves for its `run.json`: a part's result, a stamp, and the name of the file with its `scope`. |
| `countsOf` | The counts of the report in a run folder. |
| `guardChild`, `watchRun`, `stallMessage`, `STALLED_EXIT` | End a command that hangs, without output and CPU for three minutes, with `77`. |
| `startRunMeta`, `collectEnv` | The `run.json` and the machine's load of a body that writes its own record. |
| `TURBO_TOTAL_PREFIX` | The start of the line that tells the progress how many turbo tasks there are. |
| `OUTPUT_TEED_ENV`, `RETRY_BUDGET_MS`, `shaOf` | The variable that names a log already written, the time all retries may take, a checkout's commit. |

Nothing else under that folder is meant for a project, and it can change with any version.
