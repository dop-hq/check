import { dedicatedRunner } from "./machine-switches.mjs";

/**
 * How many workers a framework's run takes, and the one line that says why: here the
 * workers its grant holds (by the policy's value for its kind and size), on a
 * dedicated runner a worker per cpu capped by its free memory. A count set
 * by hand wins on both.
 */

/**
 * The variable a run's grant reaches its children in: the workers it holds here. Not a framework's
 * own variable, which a child reads as a count set by hand.
 */
export const GRANT_ENV = "DOP_CHECK_GRANT_WORKERS";

/**
 * How a framework takes its workers.
 *
 * @typedef {object} Workers
 * @property {string} env - The variable its count reaches it in
 * @property {number} perWorkerBytes - The free memory one worker needs on a dedicated runner
 * @property {boolean} handed - A script of the project's own gets the variable too
 */

/**
 * The workers a run holds here.
 *
 * @typedef {object} Grant
 * @property {number} units - The workers it holds
 * @property {string} key - The policy key of its kind and size, e.g. `verify:large`
 * @property {number} budget - The machine's budget
 * @property {string} [fallback] - Why the policy's values are the default profile's
 */

export const GIB = 1024 ** 3;

/**
 * How many workers the memory free at the start of a run carries: one per
 * `perWorker` bytes, at least 1 and at most `max`. A run that starts more than
 * the free memory holds times out across the board once other sessions
 * load the host.
 *
 * @param {number} availableBytes - Memory available now (`os.freemem()`,
 *   which reads MemAvailable on Linux)
 * @param {object} options - The budget
 * @param {number} options.perWorker - Bytes one worker needs
 * @param {number} options.max - The count on an idle host
 * @returns {number} Worker count, at least 1
 */
export function workersForMemory(availableBytes, { perWorker, max }) {
  return Math.max(1, Math.min(max, Math.floor(availableBytes / perWorker)));
}

/** @param {number} bytes - An amount @returns {string} In GB, one decimal */
const gb = (bytes) => (bytes / GIB).toFixed(1);

/**
 * The worker count of a framework's run and its line.
 *
 * @param {string} name - The framework, as the line names it
 * @param {Workers} workers - How it takes them
 * @param {object} run - The run
 * @param {Record<string, string | undefined>} run.env - Environment: a count set by hand, the dedicated-runner switch
 * @param {Grant} [run.grant] - The workers the run holds here
 * @param {number} run.cpus - The machine's cpus
 * @param {number} run.freeBytes - Its free memory now
 * @returns {{ count: string, line: string }} The count as {@link Workers.env} takes it, and
 *   `<name>: <n> workers (<why>)`
 */
export function workerCount(
  name,
  { env: variable, perWorkerBytes },
  { env, grant, cpus, freeBytes },
) {
  const said = (/** @type {string} */ count, /** @type {string} */ why) => ({
    count,
    line: `${name}: ${count} ${count === "1" ? "worker" : "workers"} (${why})`,
  });
  const machine = `${String(cpus)} cpus, ${gb(freeBytes)} GB free`;
  const byHand = env[variable];
  if (byHand) return said(byHand, `set by hand; ${machine}`);
  if (dedicatedRunner(env)) {
    const n = workersForMemory(freeBytes, {
      perWorker: perWorkerBytes,
      max: cpus,
    });
    return said(
      String(n),
      `${machine} at ${gb(perWorkerBytes)} GB per worker${n < cpus ? ": capped by memory" : ""}`,
    );
  }
  if (!grant) return said("1", `no grant; ${machine}`);
  const policy = `policy: ${grant.key}, ${String(grant.units)} of ${String(grant.budget)}${grant.fallback ? ` (${grant.fallback})` : ""}`;
  return said(String(grant.units), `${policy}; ${machine}`);
}
