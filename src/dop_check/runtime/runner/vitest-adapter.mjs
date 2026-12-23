/**
 * Vitest as `dop check` starts it: `<vitest.mjs> <run|related> [args]`, with the retry of a red file
 * alone and, for a project whose config knows nothing of `dop check`, a start that adds the
 * reporters and the worker count from outside.
 */

import { join } from "node:path";
import { WORKERS_ENV } from "./vitest-workers.mjs";

/** Whether an argument names a reporter. @param {string} a - The argument @returns {boolean} */
const namesReporter = (a) => /^--reporters?(?:=|$)/.test(a);

/**
 * The flags of a Vitest command line that choose which project and config a
 * file runs under, so a retry reruns the file the way the run did.
 *
 * @param {string[]} args - The run's arguments after `run` or `related`
 * @returns {string[]} `--project`, `--config`, `-c`, `--root` and `--dir` with their values
 */
export function retryFlags(args) {
  /** @type {string[]} */
  const kept = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (/^(?:--project|--config|-c|--root|--dir)=/.test(a)) kept.push(a);
    else if (
      /^(?:--project|--config|-c|--root|--dir)$/.test(a) &&
      i + 1 < args.length
    ) {
      kept.push(a, args[i + 1] ?? "");
      i += 1;
    }
  }
  return kept;
}

/**
 * The arguments of a Vitest whose config knows nothing of `dop check`: those of the call, and what
 * the run around it asks for in its environment. They stand right after the subcommand, before
 * anything the call itself says.
 *
 * @remarks
 * A `--reporter` on the command line replaces the reporters of the config. So one is added only
 * where the run needs one, and then with Vitest's own default beside it.
 *
 * @param {string[]} args - `<run|related> [args]`
 * @param {NodeJS.ProcessEnv} env - Environment of the run
 * @param {string} dir - The folder of the runner files
 * @returns {string[]} The arguments
 */
export function launchArgs([command = "run", ...args], env, dir) {
  const runDir = env["DOP_CHECK_RUN_DIR"];
  const workers = env[WORKERS_ENV];
  const reporters = [
    ...(env["DOP_CHECK_PROGRESS_FILE"]
      ? [`--reporter=${join(dir, "vitest-progress-reporter.mjs")}`]
      : []),
    ...(env["DOP_CHECK_VITEST_OUTCOME"]
      ? [`--reporter=${join(dir, "vitest-outcome-reporter.mjs")}`]
      : []),
    // An output file the call names is its own report's.
    ...(runDir && !args.some((a) => /^--outputFile(?:[.=]|$)/.test(a))
      ? ["--reporter=json", `--outputFile.json=${join(runDir, "results.json")}`]
      : []),
  ];
  const usual =
    reporters.length > 0 && !args.some(namesReporter)
      ? ["--reporter=default"]
      : [];
  const count =
    workers && !args.some((a) => /^--(?:maxWorkers|max-workers)(?:=|$)/.test(a))
      ? [`--maxWorkers=${workers}`]
      : [];
  return [command, ...usual, ...reporters, ...count, ...args];
}

/** The runner file that starts Vitest with {@link launchArgs}. */
const LAUNCHER = "vitest-launch.mjs";

/** @type {import("./adapters.mjs").Framework} */
export const vitestAdapter = {
  command(argv, { configured, counted, dir = import.meta.dirname }) {
    if (!configured) return [join(dir, LAUNCHER), ...argv];
    // A --reporter on the command line replaces the config's reporters, the counting one included.
    return counted && argv.some(namesReporter)
      ? [...argv, `--reporter=${join(dir, "vitest-progress-reporter.mjs")}`]
      : argv;
  },
  alone(
    [vitest = "", , ...args],
    file,
    { configured, dir = import.meta.dirname },
  ) {
    return [
      ...(configured ? [] : [join(dir, LAUNCHER)]),
      vitest,
      "run",
      ...retryFlags(args),
      file,
    ];
  },
  onTarget(argv, { configured, dir }) {
    return [
      join(dir, "vitest-retry.mjs"),
      ...(configured ? [] : ["--launch"]),
      ...vitestAdapter.command(argv, {
        configured: true,
        counted: configured,
        dir,
      }),
    ];
  },
};
