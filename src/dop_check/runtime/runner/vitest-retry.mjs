import { execFileSync, spawn } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { appendFlaky, ledgerPath } from "./flaky-ledger.mjs";
import { noRetry } from "./machine-switches.mjs";
import { retryProgressFile } from "./run-progress.mjs";

/**
 * The isolated retry of a red Vitest file. After a run is red,
 * each failed test file runs once more alone on one worker; when every red file
 * is green alone, the run passes and each failed test goes into the machine's
 * flaky ledger, one line per occurrence. A machine whose no-retry switch is on (`machine-switches.mjs`, CI by
 * default) keeps the strict rule: no retry, no ledger.
 *
 * @remarks
 * One retry, and "isolated" is the file alone, not the
 * single test, since the tests of a file share its module state. A run with an
 * unhandled error, an interrupted run or more than {@link MAX_RETRY_FILES} red
 * files is no flake and is not retried.
 */

/** Most red files a run retries; more is a broken change, not a flaky test. */
export const MAX_RETRY_FILES = 10;

/**
 * The longest all retries of one run may take, in ms: a file reruns only while
 * the time spent plus {@link RETRY_FILE_MS} fits it, so the budget
 * of the plan, which adds this, and the wait for workers sized from it hold. A file it has no
 * time for stays red.
 */
export const RETRY_BUDGET_MS = 5 * 60_000;

/** What one file's rerun is reckoned to take when the budget is checked, in ms. */
export const RETRY_FILE_MS = 60_000;

/**
 * The environment of a file run alone: one worker, no outcome file, no progress file, since
 * {@link retryRedFiles} counts the files, and no run folder, so the first run's `results.json`
 * stays the run's report.
 *
 * @param {NodeJS.ProcessEnv} env - The environment the run had
 * @returns {NodeJS.ProcessEnv} The retry's
 */
export function retryEnv(env) {
  return {
    ...env,
    DOP_CHECK_VITEST_MAX_WORKERS: "1",
    DOP_CHECK_VITEST_OUTCOME: "",
    DOP_CHECK_PROGRESS_FILE: "",
    DOP_CHECK_RUN_DIR: "",
  };
}

/**
 * The files a red run may retry.
 *
 * @param {{ reason?: string, unhandled?: number, failed?: string[] } | null | undefined} outcome - The outcome file of `vitest-outcome-reporter.mjs`
 * @returns {string[] | null} The failed test files, or null when the run is no candidate
 */
export function retryPlan(outcome) {
  if (!outcome || outcome.reason !== "failed" || outcome.unhandled !== 0)
    return null;
  const files = outcome.failed ?? [];
  return files.length > 0 && files.length <= MAX_RETRY_FILES ? files : null;
}

/**
 * Leave the retry's counts beside the run's, for its progress line.
 *
 * @param {string | undefined} file - The run's progress file, none when nobody counts
 * @param {{ done: number, total: number, red: number, file?: string }} counts - The red files that ran again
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
 * Retry the red files of a run and settle them.
 *
 * @param {{ outcome: { reason?: string, unhandled?: number, failed?: string[], projects?: Record<string, string | undefined>, tests?: { file: string, name: string, project?: string }[] } | null,
 *   run: (file: string) => Promise<number>, env?: NodeJS.ProcessEnv, sha?: string, runDir?: string,
 *   write?: (text: string) => void, now?: number, clock?: () => number, budgetMs?: number, progressFile?: string | undefined }} options - The outcome, how to
 *   run one file alone, the environment, the commit, the run folder, where a report goes, the date a ledger line
 *   carries, the clock that meters the retries and their budget ({@link RETRY_BUDGET_MS}),
 *   the run's progress file
 * @returns {Promise<{ passed: boolean, ran: string[], green: string[], skipped: string[], error: string | null }>} `passed`: the run is green
 *   after the retries; `green`: the files that were green alone; `skipped`: the red files the budget left no time for
 */
export async function retryRedFiles({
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
  const files = noRetry(env) ? null : retryPlan(outcome);
  if (!files)
    return { passed: false, ran: [], green: [], skipped: [], error: null };
  /** @type {string[]} */
  const green = [];
  /** @type {string[]} */
  const red = [];
  /** @type {string[]} */
  const skipped = [];
  const started = clock();
  /** Tell how many red files ran again, and which one runs now. @param {string} [file] - That file */
  const count = (file) =>
    writeRetryCounts(progressFile, {
      done: green.length + red.length + skipped.length,
      total: files.length,
      red: red.length + skipped.length,
      ...(file ? { file } : {}),
    });
  for (const file of files) {
    if (clock() - started + RETRY_FILE_MS > budgetMs) {
      skipped.push(file);
      continue;
    }
    count(file);
    ((await run(file)) === 0 ? green : red).push(file);
  }
  count();
  const at = new Date(now).toISOString();
  const tests = outcome?.tests ?? [];
  const projects = outcome?.projects ?? {};
  // A ledger line's lane is the Vitest project its test ran in, `unit` when unnamed.
  const ledgered = green.flatMap((file) => {
    const named = tests
      .filter((t) => t.file === file)
      .map((t) => ({ id: `${file}::${t.name}`, lane: t.project ?? "unit" }));
    return named.length > 0
      ? named
      : [{ id: `${file}::*`, lane: projects[file] ?? "unit" }];
  });
  let error = null;
  const path = ledgerPath(env);
  try {
    appendFlaky(
      ledgered.map(({ id, lane }) => ({
        at,
        lane,
        test: id,
        sha,
        run: runDir,
      })),
      { path },
    );
  } catch (e) {
    error = `flaky ledger ${path} cannot be written for ${ledgered.map((l) => l.id).join(", ")}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (green.length > 0)
    write(
      `FLAKY (passed on an isolated retry, recorded in the flaky ledger; run passes for these when no file stays red):\n${ledgered.map(({ id }) => `  - ${id}`).join("\n")}\n`,
    );
  if (red.length > 0)
    write(`RED ON THE ISOLATED RETRY (a real red): ${red.join(", ")}\n`);
  if (skipped.length > 0)
    write(
      `NOT RETRIED (the retry budget of ${String(budgetMs / 60_000)} min is spent, the run stays red): ${skipped.join(", ")}\n`,
    );
  if (error) write(`FLAKY LEDGER ERROR (run stays red): ${error}\n`);
  return {
    passed: red.length === 0 && skipped.length === 0 && error === null,
    ran: files.filter((f) => !skipped.includes(f)),
    green,
    skipped,
    error,
  };
}

/**
 * The flags of a Vitest command line that choose which project and config a
 * file runs under, so a retry reruns the file the way the run did.
 *
 * @param {string[]} args - The run's arguments after `run`
 * @returns {string[]} `--project`, `--config`, `-c` and `--root` with their values
 */
export function retryFlags(args) {
  /** @type {string[]} */
  const kept = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (/^(?:--project|--config|-c|--root)=/.test(a)) kept.push(a);
    else if (
      /^(?:--project|--config|-c|--root)$/.test(a) &&
      i + 1 < args.length
    ) {
      kept.push(a, args[i + 1] ?? "");
      i += 1;
    }
  }
  return kept;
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
 * Run one test file alone on one worker through Vitest, as a child with inherited stdio.
 *
 * @param {string} root - The checkout, where Vitest's config lives
 * @param {string} file - The test file
 * @param {NodeJS.ProcessEnv} [env] - Environment
 * @returns {Promise<number>} Its exit code (1 when it cannot start)
 */
export function runFileAlone(root, file, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [join(root, "node_modules", "vitest", "vitest.mjs"), "run", file],
      {
        cwd: root,
        env: retryEnv(env),
        stdio: "inherit",
      },
    );
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * Run one Vitest part with its isolated retry: started with an outcome file, then, when red,
 * its red files alone ({@link retryRedFiles}). A part whose caller already owns an outcome file
 * (`DOP_CHECK_VITEST_OUTCOME` set) or whose machine retries nothing starts bare.
 *
 * @param {{ start: (extra: NodeJS.ProcessEnv) => Promise<number>, retry: (file: string) => Promise<number>,
 *   env?: NodeJS.ProcessEnv, sha?: string, runDir?: string, write?: (text: string) => void,
 *   onSettled?: (settled: { failed: string[] | null, green: string[] }) => void, progressFile?: string | undefined }} part -
 *   How to start the part with extra environment, how to run one file alone, the environment,
 *   the commit and run folder a ledger line names, where the retry's report goes, and who hears
 *   the files still red when the part named every failure (null when it did not) and those
 *   green alone, and the run's progress file
 * @returns {Promise<number>} 0 when it is green or every red file was green alone, else its exit code
 */
export async function runRetried({
  start,
  retry,
  env = process.env,
  sha = "none",
  runDir = "",
  write = (t) => process.stderr.write(t),
  onSettled = () => {},
  progressFile = env["DOP_CHECK_PROGRESS_FILE"],
}) {
  if (noRetry(env) || env["DOP_CHECK_VITEST_OUTCOME"]) return start({});
  const dir = mkdtempSync(join(tmpdir(), "dop-check-outcome-"));
  const file = join(dir, "outcome.json");
  try {
    const code = await start({ DOP_CHECK_VITEST_OUTCOME: file });
    let outcome = null;
    try {
      outcome = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // no outcome file: the run died before Vitest ended, nothing to retry
    }
    if (code === 0) {
      onSettled({ failed: [], green: [] });
      return 0;
    }
    const result = await retryRedFiles({
      outcome,
      run: retry,
      env,
      sha,
      runDir,
      write,
      progressFile,
    });
    const named =
      outcome?.reason === "failed" &&
      outcome.unhandled === 0 &&
      Array.isArray(outcome.failed);
    onSettled({
      failed: named
        ? outcome.failed.filter(
            (/** @type {string} */ f) => !result.green.includes(f),
          )
        : null,
      green: result.green,
    });
    return result.passed ? 0 : code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Start a command with inherited stdio.
 *
 * @param {string[]} argv - Command and arguments
 * @param {NodeJS.ProcessEnv} env - Its environment
 * @returns {Promise<number>} Its exit code (1 when it cannot start)
 */
function startInherited([command = "", ...args], env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

// A Vitest command line with its isolated retry: `node vitest-retry.mjs <vitest.mjs> <run|related> <args…>`,
// the body of a test run on a target.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [vitest = "", command = "run", ...args] = process.argv.slice(2);
  process.exit(
    await runRetried({
      start: (extra) =>
        startInherited([process.execPath, vitest, command, ...args], {
          ...process.env,
          ...extra,
        }),
      retry: (file) =>
        startInherited(
          [process.execPath, vitest, "run", ...retryFlags(args), file],
          {
            ...retryEnv(process.env),
          },
        ),
      sha: shaOf(process.cwd()),
      runDir: process.env["DOP_CHECK_RUN_DIR"] ?? "",
    }),
  );
}
