import { dedicatedRunner } from "./machine-switches.mjs";

/**
 * How many workers a Vitest run takes, and the one line that says why: here the
 * workers its grant holds (by the policy's value for its kind and size), on a
 * dedicated runner a worker per cpu capped by its free memory. A count set
 * by hand wins on both.
 */

/**
 * The free memory one Vitest worker needs on a dedicated runner: about 1 GB measured at a
 * worker per cpu, with headroom, so a machine with 2 GB per cpu carries one per cpu.
 */
export const VITEST_PER_WORKER_BYTES = 1.5 * 1024 ** 3;

/** The variable a target hands its timeout to the body in (`34m`), for `run.json`. */
export const RUNNER_TIMEOUT_ENV = "DOP_CHECK_RUNNER_TIMEOUT";

/** The variable the count reaches Vitest in (`vitest.config.mts`). */
export const WORKERS_ENV = "DOP_CHECK_VITEST_MAX_WORKERS";

/**
 * The variable a run's grant reaches its children in: the workers it holds here, which caps the
 * workers of a browser run. Not {@link WORKERS_ENV}, which a child reads
 * as a count set by hand.
 */
export const GRANT_ENV = "DOP_CHECK_GRANT_WORKERS";

/**
 * The workers a run holds here.
 *
 * @typedef {object} Grant
 * @property {number} units - The workers it holds
 * @property {string} key - The policy key of its kind and size, e.g. `verify:large`
 * @property {number} budget - The machine's budget
 * @property {string} [fallback] - Why the policy's values are the default profile's
 */

const GIB = 1024 ** 3;

/**
 * How many workers the memory free at the start of a run carries: one per
 * `perWorker` bytes, at least 1 and at most `max`. A worker brings a
 * browser, a preview and its Worker runtime; a run that starts more than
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
 * The worker count of a Vitest run and its line.
 *
 * @param {object} run - The run
 * @param {Record<string, string | undefined>} run.env - Environment: a count set by hand, the dedicated-runner switch
 * @param {Grant} [run.grant] - The workers the run holds here
 * @param {number} run.cpus - The machine's cpus
 * @param {number} run.freeBytes - Its free memory now
 * @returns {{ count: string, line: string }} The count as {@link WORKERS_ENV} takes it, and
 *   `vitest: <n> workers (<why>)`
 */
export function vitestWorkers({ env, grant, cpus, freeBytes }) {
  const said = (/** @type {string} */ count, /** @type {string} */ why) => ({
    count,
    line: `vitest: ${count} ${count === "1" ? "worker" : "workers"} (${why})`,
  });
  const machine = `${String(cpus)} cpus, ${gb(freeBytes)} GB free`;
  const byHand = env[WORKERS_ENV];
  if (byHand) return said(byHand, `set by hand; ${machine}`);
  if (dedicatedRunner(env)) {
    const n = workersForMemory(freeBytes, {
      perWorker: VITEST_PER_WORKER_BYTES,
      max: cpus,
    });
    return said(
      String(n),
      `${machine} at ${gb(VITEST_PER_WORKER_BYTES)} GB per worker${n < cpus ? ": capped by memory" : ""}`,
    );
  }
  if (!grant) return said("1", `no grant; ${machine}`);
  const policy = `policy: ${grant.key}, ${String(grant.units)} of ${String(grant.budget)}${grant.fallback ? ` (${grant.fallback})` : ""}`;
  return said(String(grant.units), `${policy}; ${machine}`);
}

/**
 * The machine a run ran on, for its `run.json`: cpus, total memory, the Vitest worker count (a
 * count, not a share) and, on a target, the task's timeout.
 *
 * @param {{ env: Record<string, string | undefined>, cpus: number, totalBytes: number }} machine - The
 *   environment and the machine
 * @returns {{ cpus: number, memory_gb: number, timeout_min?: number, vitest_workers: number | null }} The record
 */
export function runnerRecord({ env, cpus, totalBytes }) {
  const workers = env[WORKERS_ENV] ?? "";
  const timeout = /^(\d+)m$/.exec(env[RUNNER_TIMEOUT_ENV] ?? "");
  return {
    cpus,
    memory_gb: Math.round(totalBytes / GIB),
    ...(timeout ? { timeout_min: Number(timeout[1]) } : {}),
    vitest_workers: /^\d+$/.test(workers) ? Number(workers) : null,
  };
}
