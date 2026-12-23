import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The machine's workers: the budget all runs share, the thresholds under which a run is small, the
 * workers a small run may start on rather than wait, and what each kind and size takes.
 *
 * @typedef {object} Workers
 * @property {number} budget - The workers of the machine
 * @property {number} smallBelow - A run selecting fewer test files is small
 * @property {number} smallBelowE2e - An e2e run naming fewer spec files is small
 * @property {number} smallLeast - The workers a small run may start on rather than wait
 * @property {Record<string, number>} need - The workers of each kind and size, by the policy's key
 */

/** What the `vitest:` line says of a run that takes {@link defaultWorkers}. */
export const DEFAULT_WORKERS_WHY = "default profile, policy unusable";

/**
 * The workers a run takes where `dop-burst`'s policy does not name them: a run that starts without
 * `dop-burst`, and one while `dop-burst` cannot show its policy.
 *
 * @returns {Workers} The workers of `default-workers.json`
 */
export function defaultWorkers() {
  return JSON.parse(
    readFileSync(join(import.meta.dirname, "default-workers.json"), "utf8"),
  );
}
