import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The folder that holds the runs' folders and their shared ledgers.
 *
 * @param {NodeJS.ProcessEnv} [env] - Environment
 * @returns {string} `DOP_CHECK_RUNS_DIR`, or `~/dop-check-runs`
 */
export function runsDir(env = process.env) {
  return env["DOP_CHECK_RUNS_DIR"] || join(homedir(), "dop-check-runs");
}
