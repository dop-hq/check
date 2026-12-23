import { availableParallelism, freemem, homedir } from "node:os";
import { join } from "node:path";
import { takesWorkers } from "./adapters.mjs";
import { readJsonObject } from "./json-file.mjs";
import { GRANT_ENV, WORKERS_ENV, vitestWorkers } from "./vitest-workers.mjs";

/** The variable `dop-burst` names the run a command was started by in. */
export const BURST_RUN_ENV = "DOP_BURST_RUN_ID";

/**
 * Resolve the `dop-burst` cache directory.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @returns {string} Absolute cache directory path
 */
function burstCacheDir(env = process.env) {
  return (
    env["DOP_BURST_CACHE_DIR"] || join(homedir(), ".cache", "dop", "burst")
  );
}

/**
 * The workers this run holds here: what `dop-burst` notes on the run it started this process for,
 * which can be fewer than it was asked for (`--min-workers`).
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {number} need - The workers the run asked for
 * @returns {number} The count; a run that holds none of its own (inside held workers, on CI, with
 *   `--ignore-slots`) has the grant of the run around it, else what it asked for
 */
function heldWorkers(env, need) {
  const id = env[BURST_RUN_ENV];
  const note = id
    ? readJsonObject(join(burstCacheDir(env), "runs", `${id}.json`))
    : null;
  return Number(note?.["workers"]) || Number(env[GRANT_ENV]) || need;
}

/**
 * What a run's children need to know of the workers it holds here.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {{ need: number, key: string, budget: number, fallback?: string }} asked - The workers it
 *   asked for, the policy key that named them, the machine's budget and why the policy's values are
 *   the default profile's
 * @param {{ counted: readonly string[] }} options - What it counts, which says whether it sizes a framework
 * @returns {{ env: Record<string, string>, line: string }} The variables, and the line that says its
 *   worker count, empty where nothing takes one
 */
export function grantWorkers(env, { need, ...asked }, { counted }) {
  const units = heldWorkers(env, need);
  const grant = { [GRANT_ENV]: String(units) };
  if (!takesWorkers(counted)) return { env: grant, line: "" };
  const workers = vitestWorkers({
    env: { [WORKERS_ENV]: env[WORKERS_ENV] },
    grant: { ...asked, units },
    cpus: availableParallelism(),
    freeBytes: freemem(),
  });
  return {
    env: { ...grant, [WORKERS_ENV]: workers.count },
    line: `${workers.line}\n`,
  };
}
