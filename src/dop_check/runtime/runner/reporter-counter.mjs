import { readFileSync } from "node:fs";

/**
 * Counts for a framework whose own reporter leaves them in the run's progress file.
 */

/**
 * The counts in a progress file.
 *
 * @typedef {object} ReporterCounts
 * @property {number} done - Files done
 * @property {number} total - Files in all
 * @property {number} [tests] - Tests done
 * @property {number} [red] - Red files
 * @property {number} [redTests] - Red tests
 */

/**
 * The progress file of the isolated retry of a run's reds, beside the run's own
 * (`counts.json` → `counts.retry.json`).
 *
 * @param {string} file - The run's progress file
 * @returns {string} The retry's
 */
export function retryProgressFile(file) {
  return `${file.replace(/\.json$/, "")}.retry.json`;
}

/**
 * @param {string} file - A progress file
 * @returns {ReporterCounts | null} Its counts, null when there is none yet
 */
function readCounts(file) {
  try {
    const counts = JSON.parse(readFileSync(file, "utf8"));
    return Number.isFinite(counts.done) && Number.isFinite(counts.total)
      ? counts
      : null;
  } catch {
    return null; // no file yet: the framework has not started
  }
}

/**
 * Counts the files of a run from its progress file, read each time the part is asked for. The
 * isolated retry counts into a file of its own, so the run's count stays.
 *
 * @param {import("./adapters.mjs").CounterTools} tools - The progress file and the mark
 * @returns {import("./adapters.mjs").Counter} The counter
 */
export function reporterCounter({ file, mark }) {
  /** @type {ReporterCounts | null} */
  let last = null;
  return {
    part() {
      // A file that cannot be read for a moment is no run that has not started.
      last = (file ? readCounts(file) : null) ?? last;
      if (!last) return null;
      const retry = file ? readCounts(retryProgressFile(file)) : null;
      mark(`${String(last.done)}/${String(retry?.done ?? "")}`);
      return {
        done: last.done,
        total: last.total,
        exact: true,
        finished:
          last.done >= last.total && (!retry || retry.done >= retry.total),
        ...(Number.isFinite(last.tests) ? { tests: last.tests } : {}),
        ...(Number.isFinite(last.red) ? { red: last.red } : {}),
        ...(Number.isFinite(last.redTests) ? { redTests: last.redTests } : {}),
        ...(retry ? { retry } : {}),
      };
    },
  };
}
