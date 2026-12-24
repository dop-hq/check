import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { adapterOf, frameworkOf } from "./adapters.mjs";
import { appendFlaky, ledgerPath } from "./flaky-ledger.mjs";
import { noRetry } from "./machine-switches.mjs";
import { retryProgressFile } from "./reporter-counter.mjs";
import { checkIntent, retriable } from "./run-intent.mjs";
import { noteIntent } from "./run-result.mjs";
import { runServed } from "./serve-tests.mjs";
import { startChild } from "./start-child.mjs";

/**
 * The isolated retry of a run's reds. After a run is red, each unit with a red test runs once more
 * alone on one worker; what a unit is, a file or a test, is the framework's to say
 * (`OutcomeTest.unit`). When every unit is green alone, the run passes and each red test goes into the
 * machine's flaky ledger, one line per occurrence. A machine whose no-retry switch is on
 * (`machine-switches.mjs`, CI by default) keeps the strict rule: no retry, no ledger.
 *
 * @remarks
 * A run with a problem outside its tests, an interrupted run or more than {@link MAX_RETRY_UNITS} red
 * units is no flake and is not retried.
 */

/** @typedef {import("./adapters.mjs").Outcome} Outcome */
/** @typedef {import("./adapters.mjs").OutcomeTest} OutcomeTest */
/** @typedef {import("./adapters.mjs").Framework} Framework */

/** Most units a run retries; more is a broken change, not a flaky test. */
export const MAX_RETRY_UNITS = 10;

/**
 * The longest all retries of one run may take, in ms: a unit reruns only while
 * the time spent plus {@link RETRY_UNIT_MS} fits it, so the budget
 * of the plan, which adds this, and the wait for workers sized from it hold. A unit it has no
 * time for stays red.
 */
export const RETRY_BUDGET_MS = 5 * 60_000;

/** What the rerun of one unit is reckoned to take when the budget is checked, in ms. */
export const RETRY_UNIT_MS = 60_000;

/**
 * What runs again alone.
 *
 * @typedef {object} RetryUnit
 * @property {string} name - What a reader calls it
 * @property {string[]} select - The arguments that select it
 * @property {OutcomeTest[]} tests - Its red tests, and those a red one kept from running
 */

/**
 * The units a red run may retry.
 *
 * @param {Outcome | null} outcome - How it ended
 * @returns {RetryUnit[] | null} The units, or null when the run is no candidate
 */
export function retryPlan(outcome) {
  if (!outcome || !outcome.ended || outcome.problems.length > 0) return null;
  /** @type {Map<string, RetryUnit>} */
  const units = new Map();
  for (const test of outcome.tests) {
    if (!["failed", "unreached"].includes(test.status)) continue;
    const { select, tests } = units.get(test.unit) ?? { select: [], tests: [] };
    units.set(test.unit, {
      name: test.unit,
      select: [...new Set([...select, ...test.select])],
      tests: [...tests, test],
    });
  }
  return outcome.tests.some((test) => test.status === "failed") &&
    units.size <= MAX_RETRY_UNITS
    ? [...units.values()]
    : null;
}

/**
 * Whether a unit that ran alone is green: its exit code says so, and so does its report where it left
 * one, since a test that was skipped or not found ends green too.
 *
 * @param {RetryUnit} unit - The unit
 * @param {number} code - The exit code of its run alone
 * @param {Outcome | null} outcome - What that run left, null for none
 * @returns {boolean} True when each of its tests passed
 */
export function greenAlone(unit, code, outcome) {
  if (code !== 0) return false;
  if (!outcome) return true;
  const passed = new Set(
    outcome.tests.filter((t) => t.status === "passed").map((t) => t.id),
  );
  return unit.tests.every((t) => passed.has(t.id));
}

/**
 * Leave the retry's counts beside the run's, for its progress line.
 *
 * @param {string | undefined} file - The run's progress file, none when nobody counts
 * @param {{ done: number, total: number, red: number, file?: string }} counts - The units that ran again
 */
function writeRetryCounts(file, counts) {
  if (!file) return;
  try {
    const own = retryProgressFile(file);
    // Renamed into place: a reader in the middle of a plain write finds an empty file.
    writeFileSync(`${own}.tmp`, JSON.stringify(counts));
    renameSync(`${own}.tmp`, own);
  } catch {
    // the progress line is a convenience
  }
}

/**
 * Retry the reds of a run and settle them.
 *
 * @param {object} options - The run
 * @param {Outcome | null} options.outcome - How it ended
 * @param {(unit: RetryUnit) => Promise<boolean>} options.run - Runs one unit alone and says whether it is green
 * @param {NodeJS.ProcessEnv} [options.env] - The environment
 * @param {string} [options.sha] - The commit a ledger line names
 * @param {string} [options.runDir] - The run folder a ledger line names
 * @param {(text: string) => void} [options.write] - Where a report goes
 * @param {number} [options.now] - The date a ledger line carries
 * @param {() => number} [options.clock] - The clock that meters the retries
 * @param {number} [options.budgetMs] - Their budget
 * @param {string | undefined} [options.progressFile] - The run's progress file
 * @returns {Promise<{ passed: boolean, ran: string[], green: string[], skipped: string[], error: string | null }>} `passed`:
 *   the run is green after the retries; `ran`, `green` and `skipped`: the units that ran again, those
 *   green alone and those the budget left no time for
 */
export async function retryReds({
  outcome,
  run,
  env = process.env,
  sha = "none",
  runDir = "",
  write = (t) => process.stderr.write(t),
  now = Date.now(),
  clock = Date.now,
  budgetMs = RETRY_BUDGET_MS,
  progressFile = env["DOP_CHECK_PROGRESS_FILE"],
}) {
  const units = noRetry(env) ? null : retryPlan(outcome);
  if (!units)
    return { passed: false, ran: [], green: [], skipped: [], error: null };
  /** @type {RetryUnit[]} */
  const green = [];
  /** @type {RetryUnit[]} */
  const red = [];
  /** @type {RetryUnit[]} */
  const skipped = [];
  const started = clock();
  /** Tell how many units ran again, and which one runs now. @param {RetryUnit} [unit] - That unit */
  const count = (unit) =>
    writeRetryCounts(progressFile, {
      done: green.length + red.length + skipped.length,
      total: units.length,
      red: red.length + skipped.length,
      ...(unit ? { file: unit.name } : {}),
    });
  for (const unit of units) {
    if (clock() - started + RETRY_UNIT_MS > budgetMs) {
      skipped.push(unit);
      continue;
    }
    count(unit);
    ((await run(unit)) ? green : red).push(unit);
  }
  count();
  const at = new Date(now).toISOString();
  // A test that only never ran lost no race.
  const flaky = green.flatMap((unit) =>
    unit.tests.filter((test) => test.status === "failed"),
  );
  const names = (/** @type {RetryUnit[]} */ list) => list.map((u) => u.name);
  let error = null;
  const path = ledgerPath(env);
  try {
    appendFlaky(
      flaky.map(({ id, lane }) => ({ at, lane, test: id, sha, run: runDir })),
      { path },
    );
  } catch (e) {
    error = `flaky ledger ${path} cannot be written for ${flaky.map((t) => t.id).join(", ")}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (green.length > 0)
    write(
      `FLAKY (passed on an isolated retry, recorded in the flaky ledger; run passes for these when no file stays red):\n${flaky.map(({ id }) => `  - ${id}`).join("\n")}\n`,
    );
  if (red.length > 0)
    write(`RED ON THE ISOLATED RETRY (a real red): ${names(red).join(", ")}\n`);
  if (skipped.length > 0)
    write(
      `NOT RETRIED (the retry budget of ${String(budgetMs / 60_000)} min is spent, the run stays red): ${names(skipped).join(", ")}\n`,
    );
  if (error) write(`FLAKY LEDGER ERROR (run stays red): ${error}\n`);
  return {
    passed: red.length === 0 && skipped.length === 0 && error === null,
    ran: names(units.filter((u) => !skipped.includes(u))),
    green: names(green),
    skipped: names(skipped),
    error,
  };
}

/**
 * The short sha of a checkout's HEAD for a ledger line.
 *
 * @param {string} cwd - The checkout
 * @returns {string} The sha, `none` without one
 */
export function shaOf(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "none";
  }
}

/**
 * Run each red unit of an ended run alone, in an environment and with a report of its own, and settle
 * them ({@link retryReds}).
 *
 * @param {object} run - The run
 * @param {Framework} run.framework - What it is
 * @param {Outcome | null} run.outcome - How it ended
 * @param {(unit: RetryUnit, env: NodeJS.ProcessEnv) => Promise<number>} run.retry - Runs one unit alone
 *   in an environment
 * @param {string} run.dir - A folder for the reports, which the caller removes
 * @param {NodeJS.ProcessEnv} run.env - The environment the run had
 * @param {string} [run.sha] - The commit a ledger line names
 * @param {string} [run.runDir] - The run folder a ledger line names
 * @param {(text: string) => void} [run.write] - Where the report goes
 * @param {string | undefined} [run.progressFile] - The run's progress file
 * @returns {ReturnType<typeof retryReds>} How the units ended
 */
export function retryAlone({ framework, retry, dir, env, ...settle }) {
  let alone = 0;
  return retryReds({
    ...settle,
    env,
    run: async (unit) => {
      alone += 1;
      const place = join(dir, `alone-${String(alone)}`);
      mkdirSync(place);
      const left = framework.leavesAlone(env, { dir: place });
      const code = await retry(unit, left.env);
      return greenAlone(
        unit,
        code,
        left.file === null
          ? null
          : (framework.outcome(left.file) ?? NOTHING_RAN),
      );
    },
  });
}

/**
 * Run a framework with the isolated retry of its reds: started so that it leaves its outcome, then,
 * when red, each red unit alone ({@link retryReds}). A run whose caller reads the outcome itself or
 * whose machine retries nothing starts bare. A run with an intent is held against it, and what has to
 * be red does not run again.
 *
 * @param {object} run - The run
 * @param {Framework} run.framework - What it is
 * @param {(extra: NodeJS.ProcessEnv) => Promise<number>} run.start - Starts it with more environment
 * @param {(unit: RetryUnit, env: NodeJS.ProcessEnv) => Promise<number>} run.retry - Runs one unit alone
 *   in an environment
 * @param {NodeJS.ProcessEnv} [run.env] - The environment
 * @param {string} [run.sha] - The commit a ledger line names
 * @param {string} [run.runDir] - The run folder, empty for none
 * @param {(text: string) => void} [run.write] - Where the retry's report goes
 * @param {string | undefined} [run.progressFile] - The run's progress file
 * @param {import("./run-intent.mjs").Intent | null} [run.intent] - What the call expects of its result
 * @returns {Promise<number>} 0 when it is green, every red unit was green alone or it kept to an intent
 *   that wants reds, else its exit code
 */
export async function runRetried({
  framework,
  start,
  retry,
  env = process.env,
  sha = "none",
  runDir = "",
  write = (t) => process.stderr.write(t),
  progressFile = env["DOP_CHECK_PROGRESS_FILE"],
  intent = null,
}) {
  if (!intent && (noRetry(env) || framework.owned(env))) return start({});
  const dir = mkdtempSync(join(tmpdir(), "dop-check-outcome-"));
  let signalled = false;
  const onSignal = () => {
    signalled = true;
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    const own = framework.leaves({ dir, runDir });
    const code = await start(own.env);
    // A signal ends the run, not one command of it.
    if (signalled) return code || 1;
    if (code === 0 && !intent) return 0;
    // Without an outcome the run died before it ended, and nothing is retried.
    const outcome = framework.outcome(own.file);
    const settled = await retryAlone({
      framework,
      outcome:
        code === 0 ? null : intent ? retriable(intent, outcome) : outcome,
      retry: async (unit, aloneEnv) =>
        signalled ? 1 : await retry(unit, aloneEnv),
      dir,
      env,
      sha,
      runDir,
      write,
      progressFile,
    });
    const ended = settled.passed ? 0 : code;
    if (!intent) return ended;
    const check = checkIntent(intent, outcome, settled);
    noteIntent(runDir, { ...intent, check });
    if (check.holds === null) return ended;
    write(
      `INTENT ${check.holds ? "MET" : "NOT MET"} (${String(check.expected_red.length)} red as expected)\n`,
    );
    return check.holds ? 0 : code || 1;
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The signals that end a run. */
const SIGNALS = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);

/** The outcome of a run that should have left one and did not. @type {Outcome} */
const NOTHING_RAN = { ended: false, problems: [], tests: [] };

/**
 * What stands around the tests of a run.
 *
 * @typedef {object} Around
 * @property {import("./run-intent.mjs").Intent} [intent] - What the call expects of their result
 * @property {string[]} [serve] - The command that gets them their server
 */

/** The flag of this file that carries {@link Around}. */
const AROUND_FLAG = "--around=";

/**
 * A run of a framework with its isolated retry, as one command for Node on a target.
 *
 * @param {string} adapter - The framework's name in the plan
 * @param {string[]} argv - Its script and arguments
 * @param {{ configured: boolean, dir: string } & Around} options - Whether its config reads the
 *   environment itself, the folder of the runner files there, and what stands around the tests
 * @returns {string[]} The arguments
 */
export function retriedCommand(adapter, argv, { configured, dir, ...around }) {
  return [
    join(dir, "retry.mjs"),
    adapter,
    ...(Object.keys(around).length > 0
      ? [`${AROUND_FLAG}${JSON.stringify(around)}`]
      : []),
    ...(configured ? [] : ["--launch"]),
    ...(frameworkOf(adapter)?.command(argv, {
      configured: true,
      counted: configured,
      dir,
    }) ?? argv),
  ];
}

// The body of a test run on a target: `node retry.mjs <adapter> [--around=<json>] [--launch] <script>
// <args…>`. `--launch` stands for a project whose config knows nothing of `dop check`.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [adapter = "", ...own] = process.argv.slice(2);
  const framework = frameworkOf(adapter);
  if (!framework) throw new Error("no framework named");
  const said = own[0]?.startsWith(AROUND_FLAG) ? own.shift() : undefined;
  /** @type {Around} */
  const around = said ? JSON.parse(said.slice(AROUND_FLAG.length)) : {};
  const configured = own[0] !== "--launch";
  const argv = configured ? own : own.slice(1);
  const cwd = process.cwd();
  const runDir = process.env["DOP_CHECK_RUN_DIR"] ?? "";
  const write = (/** @type {string} */ text) => process.stderr.write(text);
  const node = (
    /** @type {string[]} */ args,
    /** @type {NodeJS.ProcessEnv} */ env,
  ) => startChild({ command: process.execPath, args, cwd, env, name: adapter });
  process.exit(
    await runServed(
      {
        serve: around.serve,
        cwd,
        env: process.env,
        workersEnv: adapterOf(adapter).workers?.env,
        runDir,
        write,
      },
      (env) =>
        runRetried({
          framework,
          start: (extra) =>
            node(framework.command(argv, { configured, counted: false }), {
              ...env,
              ...extra,
            }),
          retry: (unit, aloneEnv) =>
            node(framework.alone(argv, unit.select, { configured }), aloneEnv),
          env,
          intent: around.intent ?? null,
          sha: shaOf(cwd),
          runDir,
          write,
        }),
    ),
  );
}
