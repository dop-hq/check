/**
 * Playwright as `dop check` starts it: `<cli.js> test [args]`, its tests counted from the lines of its
 * `list` reporter, and its outcome and the retry of a red test alone read from its JSON report.
 */

import { dirname, join, relative, resolve } from "node:path";
import { readJsonObject } from "./json-file.mjs";
import {
  aloneFlags,
  literally,
  namesFlag,
  reporterFlag,
} from "./playwright-args.mjs";
import { playwrightRecord } from "./playwright-record.mjs";
import { errorsOf, testsOf } from "./playwright-report.mjs";
import { PLAYWRIGHT_WORKERS, WORKERS_ENV } from "./playwright-workers.mjs";
import { retryCounts } from "./reporter-counter.mjs";

/**
 * Counts the tests of a Playwright run. Its total comes from the line `Running N tests`. Each
 * isolated retry is a Playwright run of its own, whose tests are counted apart: a line of a project's
 * own body announces it, and `retry.mjs` counts its units in a file before it starts one.
 *
 * @remarks
 * A test that is expected to fail prints the sign of a red one, so it counts as red here; the run's
 * exit code and its report know better.
 *
 * @param {import("./adapters.mjs").CounterTools} tools - The progress file, the clock and the mark
 * @returns {import("./adapters.mjs").Counter} The counter
 */
function playwrightCounter({ file, clock, mark }) {
  /** @type {number | null} */
  let total = null;
  /** @type {Map<string, boolean>} Test number → its last result was red */
  const done = new Map();
  /** @type {Map<string, { file: string, name: string, at: number }>} The red tests by number */
  const reds = new Map();
  /** @type {{ total: number, runs: number, done: Map<string, boolean> } | null} */
  let retry = null;
  /** The next `Running N tests` line is a retry's. */
  let retryNext = false;
  /** The test lines now are a retry's. */
  let inRetry = false;
  /** They are one of `retry.mjs`, which counts them. */
  let counted = false;
  return {
    line(line) {
      if (/^e2e: isolated retry of /.test(line) && total !== null) {
        retry ??= { total: 0, runs: 0, done: new Map() };
        retryNext = true;
        return true;
      }
      const running = /^\s*Running (\d+) tests? using \d+ workers?/.exec(line);
      if (running) {
        if (retryNext && retry) {
          retry.total += Number(running[1]);
          retry.runs += 1;
          retryNext = false;
          inRetry = true;
          mark(`retry ${String(retry.total)}`);
          return true;
        }
        if (total !== null && retryCounts(file)) {
          counted = true;
          return true;
        }
        total = Number(running[1]);
        done.clear();
        reds.clear();
        retry = null;
        inRetry = false;
        mark("0");
        return true;
      }
      const ended =
        /^\s*([✓✘×-])\s+(\d+) (?:\[[^\]]*\] › )?(\S.*?)(?::\d+)* › (.*?)(?: \([\d.]+m?s\))?$/.exec(
          line,
        );
      if (!ended) return false;
      if (counted) return true;
      const number = ended[2] ?? "";
      const red = ended[1] === "✘" || ended[1] === "×";
      if (inRetry && retry) {
        retry.done.set(`${String(retry.runs)}:${number}`, red);
        mark(`retry ${String(retry.done.size)}`);
        return true;
      }
      done.set(number, red);
      if (red)
        reds.set(number, {
          file: ended[3] ?? "",
          name: ended[4] ?? "",
          at: clock(),
        });
      else reds.delete(number);
      mark(String(done.size));
      return true;
    },
    part() {
      if (total === null) return null;
      const again = counted
        ? retryCounts(file)
        : retry && {
            done: retry.done.size,
            total: retry.total,
            red: [...retry.done.values()].filter(Boolean).length,
          };
      return {
        done: done.size,
        total,
        exact: true,
        finished:
          done.size >= total &&
          !retryNext &&
          (!again || again.done >= again.total),
        red: [...done.values()].filter(Boolean).length,
        ...(again ? { retry: again } : {}),
      };
    },
    reds: () => [...reds.values()],
  };
}

/** The variable that names the report a run around this one reads its outcome from. */
const OUTCOME_ENV = "DOP_CHECK_PLAYWRIGHT_OUTCOME";

/** Playwright's own variable for the file of its JSON report. */
const REPORT_ENV = "PLAYWRIGHT_JSON_OUTPUT_FILE";

/** The runner file that starts Playwright with {@link launch}. */
const LAUNCHER = "playwright-launch.mjs";

/**
 * How a Playwright starts whose config knows nothing of `dop check`: with the arguments of the call,
 * and what the run around it asks for in its environment. What the call itself says stays.
 *
 * @param {string[]} args - `test [args]`
 * @param {NodeJS.ProcessEnv} env - Environment of the run
 * @returns {{ args: string[], env: Record<string, string> }} The arguments, and what the environment
 *   gets beside them
 */
export function launch([command = "test", ...args], env) {
  const runDir = env["DOP_CHECK_RUN_DIR"];
  const workers = env[WORKERS_ENV];
  const report =
    env[OUTCOME_ENV] || (runDir ? resolve(runDir, "results.json") : "");
  return {
    args: [
      command,
      ...args,
      ...reporterFlag(args, report !== ""),
      ...(runDir && !namesFlag(args, ["--output"])
        ? [`--output=${resolve(runDir, "test-results")}`]
        : []),
      ...(workers && !namesFlag(args, ["-j", "--workers"])
        ? [`--workers=${workers}`]
        : []),
    ],
    env: {
      // An HTML report the call names must not open and wait for a reader.
      PLAYWRIGHT_HTML_OPEN: "never",
      ...(report ? { [REPORT_ENV]: report } : {}),
    },
  };
}

/**
 * What a report says of a run's tests. A red test runs again with those it kept from running: the
 * rest of a serial group cannot run without it.
 *
 * @param {Record<string, any>} report - `results.json`
 * @returns {import("./adapters.mjs").Outcome} The outcome
 */
function outcomeOf(report) {
  const { rootDir = "", configFile } = report["config"] ?? {};
  const home = configFile ? dirname(configFile) : rootDir;
  const tests = testsOf(report);
  /** The last red test of a file in a project. @type {Map<string, string>} */
  const lastRed = new Map();
  return {
    ended: !tests.some((t) => t.results.at(-1)?.status === "interrupted"),
    problems: errorsOf(report).map(({ text }) => text.split("\n")[0] ?? ""),
    tests: tests.map((test) => {
      const path = join(rootDir, test.file);
      const file = relative(home, path);
      const project = test.project ? ` [${test.project}]` : "";
      const id = `${file}::${test.names.join(" > ")}${project}`;
      /** @type {import("./adapters.mjs").OutcomeTest["status"]} */
      const status =
        test.status === "unexpected"
          ? "failed"
          : test.status !== "skipped"
            ? "passed"
            : test.expectedStatus === "skipped"
              ? "skipped"
              : "unreached";
      const place = `${file}${project}`;
      if (status === "failed") lastRed.set(place, id);
      return {
        id,
        file,
        lane: "e2e",
        status,
        unit: status === "unreached" ? (lastRed.get(place) ?? place) : id,
        select: [
          ...(test.project ? [`--project=${test.project}`] : []),
          `^${literally(path)}$:${String(test.line)}:${String(test.column)}`,
        ],
      };
    }),
  };
}

/** @type {import("./adapters.mjs").Framework} */
const framework = {
  command: (argv, { configured, dir = import.meta.dirname }) =>
    configured ? argv : [join(dir, LAUNCHER), ...argv],
  alone: (
    [cli = "", , ...args],
    select,
    { configured, dir = import.meta.dirname },
  ) => [
    ...(configured ? [] : [join(dir, LAUNCHER)]),
    cli,
    "test",
    ...aloneFlags(args),
    "--retries=0",
    "--workers=1",
    ...select,
  ],
  owned: (env) => Boolean(env[OUTCOME_ENV]),
  leaves({ dir, runDir }) {
    const file = resolve(runDir || dir, "results.json");
    return { file, env: { [OUTCOME_ENV]: file, [REPORT_ENV]: file } };
  },
  outcome(file) {
    const said = readJsonObject(file);
    return said ? outcomeOf(said) : null;
  },
  // A run folder of its own, so the first run's report and artefacts stay the run's.
  leavesAlone(env, { dir }) {
    const file = join(dir, "results.json");
    return {
      file,
      env: {
        ...env,
        [WORKERS_ENV]: "1",
        [OUTCOME_ENV]: file,
        [REPORT_ENV]: file,
        DOP_CHECK_PROGRESS_FILE: "",
        DOP_CHECK_RUN_DIR: dir,
      },
    };
  },
};

/**
 * Names the browser of a target in `DOP_CHECK_CHROME`, for a config that takes one: a target's image
 * holds Playwright's Chromium and no system Chrome.
 */
const FIND_CHROME = `c=$(ls -d "\${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-*/chrome-linux*/chrome 2>/dev/null | head -1); [ -z "$c" ] || export DOP_CHECK_CHROME="$c"`;

/** @type {import("./adapters.mjs").Adapter & { framework: import("./adapters.mjs").Framework }} */
export const playwrightAdapter = {
  counts: "e2e",
  unit: "tests",
  lane: "e2e",
  counter: playwrightCounter,
  mixes: false,
  workers: PLAYWRIGHT_WORKERS,
  records: true,
  tests({ stats }) {
    if (typeof stats?.expected !== "number") return null;
    const { expected = 0, unexpected = 0, flaky = 0, skipped = 0 } = stats;
    return {
      passed: expected + flaky,
      total: expected + unexpected + flaky + skipped,
    };
  },
  record: playwrightRecord,
  framework,
  prepare: FIND_CHROME,
};
