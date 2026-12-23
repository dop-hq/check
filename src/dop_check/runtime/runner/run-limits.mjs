/** The waits of a run and the exit codes that are no verdict of its tests. */

/**
 * The foreground call a session hands a run over in, in ms: 90 minutes.
 */
export const CALL_MS = 5400 * 1000;

/** What the call keeps back from a large run's wait for starting and ending the run, in ms. */
export const CALL_MARGIN_MS = 60_000;

/**
 * How long a run handed over in the short call (named test files, the checks) waits for its
 * workers, in ms.
 */
export const SHORT_WAIT_MS = 10 * 60_000;

/** Exit code of a run that waited in vain for its workers. */
export const SLOT_WAIT_EXIT = 76;

/** Set to `1` in a run's environment so its children take no workers of their own. */
export const SLOT_HELD_ENV = "DOP_CHECK_SLOT_HELD";

/**
 * How long a large run may wait for its workers: the call less the run's own
 * longest life and {@link CALL_MARGIN_MS}, so wait and run end inside the
 * call by the run's own verdict.
 *
 * @param {number} runMs - The longest the run lives once it holds its workers
 * @returns {number} Milliseconds, at least 0
 */
export function heavyWaitMs(runMs) {
  return Math.max(0, CALL_MS - CALL_MARGIN_MS - runMs);
}
