import { GIB, workerCount } from "./worker-count.mjs";

/** How Vitest takes its workers. */

/** The variable a target hands its timeout to the body in (`34m`), for `run.json`. */
export const RUNNER_TIMEOUT_ENV = "DOP_CHECK_RUNNER_TIMEOUT";

/** The variable the count reaches Vitest in (`vitest.config.mts`). */
export const WORKERS_ENV = "DOP_CHECK_VITEST_MAX_WORKERS";

/**
 * About 1 GB was measured at a worker per cpu; with headroom a machine with 2 GB per cpu carries one
 * per cpu.
 *
 * @type {import("./worker-count.mjs").Workers}
 */
export const VITEST_WORKERS = {
  env: WORKERS_ENV,
  perWorkerBytes: 1.5 * GIB,
  handed: true,
};

/**
 * The worker count of a Vitest run and its line.
 *
 * @param {Parameters<typeof workerCount>[2]} run - The run
 * @returns {ReturnType<typeof workerCount>} The count and `vitest: <n> workers (<why>)`
 */
export function vitestWorkers(run) {
  return workerCount("vitest", VITEST_WORKERS, run);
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
