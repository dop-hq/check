import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { frameworkOf } from "./adapters.mjs";
import { retryAlone, shaOf } from "./retry.mjs";

/**
 * What a project's own body may use of these files, and the one module it imports. It finds it by
 * `DOP_CHECK_RUNNER_DIR` (`runner-dir.mjs`), since the files lie elsewhere on each machine. Whatever is
 * not exported here is free to change.
 */

export { OUTPUT_TEED_ENV } from "./output-teed.mjs";
export { RETRY_BUDGET_MS, shaOf } from "./retry.mjs";
export { collectEnv } from "./run-env.mjs";
export { startRunMeta } from "./run-meta.mjs";
export { countsOf, notePart, noteStamp, SCOPE_FILE } from "./run-result.mjs";
export { guardChild, stallMessage } from "./stall-guard.mjs";
export { TURBO_TOTAL_PREFIX } from "./turbo-adapter.mjs";
export { STALLED_EXIT, watchRun } from "./watch-run.mjs";

const here = (/** @type {string} */ name) => join(import.meta.dirname, name);

/** The files a body starts or names by path. */
export const FILES = Object.freeze({
  /** `node <retry> <adapter> <script> <args…>`: a framework with its isolated retry. */
  retry: here("retry.mjs"),
  /** `node <withMeta> --dir <run folder> … -- <command…>`: a command that leaves a `run.json`. */
  withMeta: here("run-with-meta.mjs"),
  /** The Vitest reporter that writes `DOP_CHECK_VITEST_OUTCOME`. */
  vitestOutcome: here("vitest-outcome-reporter.mjs"),
  /** The Vitest reporter that writes `DOP_CHECK_PROGRESS_FILE`. */
  vitestProgress: here("vitest-progress-reporter.mjs"),
});

/**
 * Give the reds of a run that a body started itself their isolated retry.
 *
 * @param {object} run - The run
 * @param {string} run.adapter - Its framework, by the name in a plan
 * @param {string} run.outcomeFile - The outcome it left
 * @param {(select: string[], env: NodeJS.ProcessEnv) => Promise<number>} run.alone - Runs what the
 *   arguments select, alone, in an environment, and resolves with the exit code
 * @param {string} [run.cwd] - The checkout, whose commit a ledger line names
 * @param {NodeJS.ProcessEnv} [run.env] - The environment the run had
 * @param {string} [run.runDir] - The run folder a ledger line names
 * @param {(text: string) => void} [run.write] - Where the report goes
 * @returns {ReturnType<typeof retryAlone>} `passed` when every red was green alone; `green`: which those are
 */
export async function retryOutcome({
  adapter,
  outcomeFile,
  alone,
  cwd = process.cwd(),
  env = process.env,
  runDir = env["DOP_CHECK_RUN_DIR"] ?? "",
  ...rest
}) {
  const framework = frameworkOf(adapter);
  if (!framework) throw new Error(`${adapter} has no isolated retry`);
  const dir = mkdtempSync(join(tmpdir(), "dop-check-alone-"));
  try {
    return await retryAlone({
      framework,
      outcome: framework.outcome(outcomeFile),
      retry: (unit, aloneEnv) => alone(unit.select, aloneEnv),
      dir,
      env,
      sha: shaOf(cwd),
      runDir,
      ...rest,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
