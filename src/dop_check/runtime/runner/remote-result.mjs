import { join } from "node:path";

/**
 * What a run on a target leaves in the run folder that comes home, and the code it ends with when
 * it gave no verdict: the names the body there (`run-burst-body.mjs`, `run-burst.mjs`)
 * writes and the settle here (`run-remote-settle.mjs`) reads.
 */

/** Exit code of a remote run that gave no verdict (the target, network or auth failed). */
export const REMOTE_FAILED_EXIT = 78;

/** Exit code of a run someone cancelled. */
export const CANCEL_EXIT = 79;

/** The task a split run's e2e part runs in, beside the run's first task. */
export const E2E_TASK = "e2e";

/** The file that holds the tree the runner tested, after the patch. */
export const TREE_FILE = "tree.txt";

/**
 * The runner's flaky ledger: the settle here moves its lines into this machine's ledger
 * (`run-remote-settle.mjs`).
 */
export const RUN_LEDGER_FILE = "flaky-ledger.jsonl";

/**
 * The folder a task's run folder comes home to: the first task's is the run folder, every other
 * one's a folder of its own in it.
 *
 * @param {string} folder - The run folder
 * @param {string} task - The task
 * @param {string} first - The run's first task
 * @returns {string} Where its artifact goes
 */
export function taskFolder(folder, task, first) {
  return task === first ? folder : join(folder, `task-${task}`);
}
