# dop-check

`dop check` runs a project's tests through [`dop burst`](https://github.com/dop-hq/burst) and tells you what is red.

- **A digest in place of the log.** The reds, grouped by their first error line, with the diff of an assertion.
- **An isolated retry.** A red Vitest file or Playwright test runs once more, alone; when it is green then, the run passes and the test is listed as flaky.
- **Progress.** `dop burst --status` shows the files or tests, the reds and the time that is left.
- **A run folder.** The log, the framework's report and artefacts, the machine's load and a `run.json`.
- **Here or on a target.** `dop-burst`'s policy decides, and the result is the same.

## Use

In a project with Vitest or Playwright, without any configuration:

```sh
dop check test                      # the whole suite
dop check test src/draw.test.ts     # one file
dop check related                   # the tests that reach what changed since the default branch
dop check related src/draw.ts       # the tests that reach one file
dop check e2e                       # the Playwright tests
dop check e2e e2e/draw.spec.ts:12   # one test
dop check test --log                # the output as it comes, without a digest
```

A digest looks like this:

```text
command: dop check test   run folder: ~/dop-check-runs/2026-12-23-1a2b3c4-test-0915   session: none   HEAD: 1a2b3c4
result: exit 1 · outcome failed · 41/42 passed · 0.4 min · slot waited 0.0 min
reds: 1 in 1 groups
- assertion · tests/draw.test.ts › draws a line — AssertionError: expected 28 to be 32 (tests/draw.test.ts:41)
```

### A test that has to be red

A test written before its code has to fail, and a call can say so:

```sh
dop check test src/draw.test.ts --intent red        # every test it runs has to be red
dop check test --expect-red "draw.test.ts::a line"  # this one has to be red, and no other may be
```

The run is green when the expected tests are red.
It is red when one of them is green, was skipped or is not there, and when a file does not load.
An expected red runs no second time, and the digest shows it apart from the others with its error.
`--expect-red` may stand more than once; its title is part of a name, or the whole one where a test has just that.
`--intent regression` and `--intent wip` say in the record what a run was for and change nothing else.

### A server beside the e2e tests

Playwright's own `webServer` works as it does without `dop check`.
It starts again for each isolated retry, though, and takes the number of workers as it is.
A project that builds first, or starts a server for each worker, names a command in `dop-check.json` instead:

```json
{ "serve": ["node", "tools/serve.mjs"] }
```

The command builds and starts what the tests need, here or on the target, and stays until it is ended.
Once the server is up it prints one line: `{"version": 2, "env": {"BASE_URL": "http://127.0.0.1:4100"}}`.
[docs/serve.md](docs/serve.md) says what it is told, what it may answer and how it ends.

| Exit | Meaning |
|---|---|
| the tests' own | They ran; `0` is green, or red as the call expected. |
| `64` | The call cannot be read. |
| `76` | No workers in time; nothing ran. |
| `78` | No verdict: neither red nor green. |
| `79` | Cancelled. |

## Needs

Python 3.12, Node.js, `dop-burst` and a git checkout.
Installed beside [`dop-flow`](https://github.com/dop-hq/flow), the command is `dop check`; `dop-check` is the same command.
A target gets the checkout without its installed packages, so its `prepare_cmd` in `dop-burst`'s policy installs them, for example with `npm ci`.
The browsers of a Playwright project belong in the target's image or in the same command: `npx playwright install`.
`dop check e2e` builds nothing and starts no server; the `webServer` of the Playwright config does.

## A project's own kinds

`dop-check.json` pins the version and names the command that plans the project's own kinds of run: [The rules of a project](docs/rules.md).

## More

- [Architecture and premises](docs/adr/0001-architecture.md), amended for [frameworks, intent and server](docs/adr/0002-frameworks-intent-server.md)
- [Terms](CONTEXT.md)
- [Contributing](CONTRIBUTING.md)
