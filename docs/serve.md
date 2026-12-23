# The server of a run's tests

A project names a command that builds and starts what its tests talk to: `serve` in `dop-check.json` for the `e2e` kind of the default rules, or `serve` in a plan of its own rules ([rules.md](rules.md)).
`dop check` knows no build, no port and no framework of a server.
It starts the command, waits for one line, runs the tests and ends it.

## What the command is told

It starts in the project's folder, once the run holds its workers, here or on the target.
`DOP_CHECK_SERVE_WORKERS` is the number of workers the tests will run on.
It is `1` on a target without `DOP_CHECK_DEDICATED_RUNNER` ([rules.md](rules.md)) and without a number set by hand, and the tests then run on one worker too.
A `--workers` of the call itself reaches only the tests: a server for each worker needs `DOP_CHECK_PLAYWRIGHT_WORKERS` instead.
Its environment is the tests' own.

## What it answers

One line of JSON on stdout, once the tests can start:

```json
{ "version": 2, "env": { "PORTS": "4100,4101" }, "workers": 2 }
```

| Field | Meaning |
| --- | --- |
| `version` | `2`, the version of the format in [rules.md](rules.md). |
| `env` | The environment the tests get on top of theirs, a text for each name. |
| `workers` | Optional: how many workers the server carries, when they are fewer than it was told. The tests then take as many. |

Anything else it prints, before or after, goes to `serve.log` in the run folder.
A line of JSON without `version` and `env` is such output too.

A project that gives each worker a server of its own starts `DOP_CHECK_SERVE_WORKERS` of them and names their ports in `env`.
A test finds its own by `test.info().parallelIndex`.

## How it ends

The command must keep running: the server counts as gone when the command ends.
It stays for the isolated retries, and is ended after the last test, green or red, when the run is cancelled, and when the run is killed.
Its whole process group gets `SIGTERM`, and `SIGKILL` once the command has ended or five seconds later.
A process that moves itself to a group of its own is not reached.

## When it fails

A command that ends before its line, answers something that cannot be read or takes longer than ten minutes leaves no test run.
`DOP_CHECK_SERVE_TIMEOUT_MS` sets another time.
A command that ends while the tests run takes their result with it.
In each case the run is red, also under `--intent red`; `run.json` has the `outcome` `error` with the reason in `error`, and the digest repeats what the command printed last.
