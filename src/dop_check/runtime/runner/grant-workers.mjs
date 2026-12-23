import { availableParallelism, freemem, homedir } from "node:os";
import { join } from "node:path";
import { sizedBy } from "./adapters.mjs";
import { readJsonObject } from "./json-file.mjs";
import { dedicatedRunner } from "./machine-switches.mjs";
import { GRANT_ENV, workerCount } from "./worker-count.mjs";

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
 * @param {{ adapter: string | null, counted: readonly string[] }} options - The framework it starts, null
 *   for a script of the project's own, and what that counts: they say which framework it sizes
 * @returns {{ env: Record<string, string>, line: string }} The variables, and a line for each worker
 *   count, empty where nothing takes one
 */
export function grantWorkers(env, { need, ...asked }, { adapter, counted }) {
  const units = heldWorkers(env, need);
  const sized = sizedBy(adapter, counted).map(({ name, workers }) => ({
    variable: workers.env,
    ...workerCount(name, workers, {
      env: { [workers.env]: env[workers.env] },
      grant: { ...asked, units },
      cpus: availableParallelism(),
      freeBytes: freemem(),
    }),
  }));
  return {
    env: {
      [GRANT_ENV]: String(units),
      ...Object.fromEntries(sized.map((s) => [s.variable, s.count])),
    },
    line: sized.map((s) => `${s.line}\n`).join(""),
  };
}

/**
 * What a run's children need to know of the workers a machine carries that runs this one run alone.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string | null} adapter - The framework it starts, null for a script of the project's own
 * @returns {{ env: Record<string, string>, line: string }} The variables no count is set in yet, and a
 *   line for each; both empty on any other machine
 */
export function carriedWorkers(env, adapter) {
  const sized = dedicatedRunner(env)
    ? sizedBy(adapter).filter(({ workers }) => !env[workers.env])
    : [];
  const counts = sized.map(({ name, workers }) => ({
    variable: workers.env,
    ...workerCount(name, workers, {
      env,
      cpus: availableParallelism(),
      freeBytes: freemem(),
    }),
  }));
  return {
    env: Object.fromEntries(counts.map((c) => [c.variable, c.count])),
    line: counts.map((c) => `${c.line}\n`).join(""),
  };
}
