import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { attemptLater, findUp, overrideValue } from "./env-probes.mjs";
import { WORKERS_ENV } from "./vitest-workers.mjs";

/** What a run's record says of Vitest. */

/** The config names Vitest looks for, its own before Vite's. */
const VITEST_CONFIGS = ["vitest", "vite"].flatMap((name) =>
  ["ts", "mts", "cts", "js", "mjs", "cjs"].map(
    (ext) => `${name}.config.${ext}`,
  ),
);

/**
 * The Vitest block, resolved through Vitest's own config loader; defaults are
 * Vitest's (`fileParallelism` true, `isolate` true).
 *
 * @param {string} cwd - Where the vitest config lives
 * @param {string[]} overrides - From {@link cliOverrides}
 * @returns {Promise<Record<string, unknown>>} The `env.vitest` block
 */
async function vitestBlock(cwd, overrides) {
  /** @type {any} */
  const resolved = await attemptLater(async () => {
    const local = findUp(cwd, "node_modules/vitest/dist/node.js");
    if (!local) return null;
    const { resolveConfig } = await import(pathToFileURL(local).href);
    const file = VITEST_CONFIGS.map((name) => join(cwd, name)).find(existsSync);
    if (!file) return (await resolveConfig({ root: cwd })).test;
    // Vitest 5 resolves every project along with the root, which takes seconds; the root's own
    // values are all this block holds.
    const { loadConfigFromFile } = await import(
      pathToFileURL(createRequire(local).resolve("vite")).href
    );
    const loaded = await loadConfigFromFile(
      { command: "serve", mode: "test" },
      file,
      cwd,
    );
    const { projects: _projects, ...test } = loaded?.config.test ?? {};
    return (await resolveConfig({ ...test, root: cwd, config: false })).test;
  });
  const num = (/** @type {string | null} */ v) =>
    v === null ? null : Number(v);
  return {
    pool: resolved?.pool ?? null,
    max_workers:
      num(overrideValue(overrides, ["--maxWorkers", "--max-workers"])) ??
      resolved?.maxWorkers ??
      null,
    min_workers:
      num(overrideValue(overrides, ["--minWorkers"])) ??
      resolved?.minWorkers ??
      null,
    file_parallelism: overrides.includes("--no-file-parallelism")
      ? false
      : resolved
        ? (resolved.fileParallelism ?? true)
        : null,
    isolate: resolved ? (resolved.isolate ?? true) : null,
    environment:
      overrideValue(overrides, ["--environment"]) ??
      resolved?.environment ??
      null,
    test_timeout_ms:
      num(overrideValue(overrides, ["--testTimeout"])) ??
      resolved?.testTimeout ??
      null,
  };
}

/** @type {import("./adapters.mjs").RecordBlock} */
export const vitestRecord = {
  package: "vitest",
  valueFlags: [
    "--project",
    "--pool",
    "--maxWorkers",
    "--max-workers",
    "--minWorkers",
    "--testTimeout",
    "--environment",
    "-c",
    "--config",
    "--reporter",
  ],
  selectionFlags: [],
  envVars: ["VITEST_MAX_THREADS", WORKERS_ENV],
  read: vitestBlock,
};
