/**
 * What `dop check` knows of the tools a run's parts run, one adapter each. The caller, the body and
 * the settlement ask an adapter and never compare its name.
 */

import { vitestAdapter } from "./vitest-adapter.mjs";

/**
 * How an adapter is asked for a command.
 *
 * @typedef {object} CommandOptions
 * @property {boolean} configured - The project's own config reads `dop check`'s environment, so
 *   nothing is added for it
 * @property {string} [dir] - The folder of the runner files, default the one this file is in
 */

/**
 * What a framework that `dop check` starts itself can be asked for. Each command is a list of
 * arguments for Node.
 *
 * @typedef {object} Framework
 * @property {(argv: string[], options: CommandOptions & { counted: boolean }) => string[]} command -
 *   The whole run; `counted` when its progress is
 * @property {(argv: string[], file: string, options: CommandOptions) => string[]} alone - One red
 *   file of that run
 * @property {(argv: string[], options: CommandOptions & { dir: string }) => string[]} onTarget - The
 *   whole run with its isolated retry, as one command
 */

/**
 * One tool.
 *
 * @typedef {object} Adapter
 * @property {string} counts - The key its progress is counted under
 * @property {boolean} mixes - Its parts of one place run together and show as one lane
 * @property {boolean} takesWorkers - Its worker count follows from the workers the run holds
 * @property {boolean} records - A command of it leaves a `run.json` of its own
 * @property {Framework} [framework] - Set when `dop check` can start it itself
 */

/** @type {Readonly<Record<string, Adapter>>} */
const ADAPTERS = {
  turbo: { counts: "turbo", mixes: false, takesWorkers: false, records: false },
  vitest: {
    counts: "vitest",
    mixes: true,
    takesWorkers: true,
    records: false,
    framework: vitestAdapter,
  },
  playwright: {
    counts: "e2e",
    mixes: false,
    takesWorkers: false,
    records: true,
  },
};

/**
 * The adapter of a name.
 *
 * @param {string} id - Its name in a plan
 * @returns {Adapter} The adapter
 * @throws {Error} When this version has none of that name
 */
export function adapterOf(id) {
  const adapter = Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id] : undefined;
  if (!adapter)
    throw new Error(
      `no adapter «${id}», only ${Object.keys(ADAPTERS).join(", ")}`,
    );
  return adapter;
}

/**
 * The framework of a plan's body.
 *
 * @param {string | null} id - The plan's `adapter`, null for a script of the project's own
 * @returns {Framework | null} What starts and repeats it, null for the project's script
 * @throws {Error} When this version cannot start a framework of that name
 */
export function frameworkOf(id) {
  if (id === null) return null;
  const { framework } = adapterOf(id);
  if (!framework) throw new Error(`the adapter «${id}» starts no body`);
  return framework;
}

/**
 * Whether one of the counted parts takes its worker count from the run's workers.
 *
 * @param {readonly string[]} counted - The keys the run counts under
 * @returns {boolean} True when one does
 */
export function takesWorkers(counted) {
  return Object.values(ADAPTERS).some(
    (a) => a.takesWorkers && counted.includes(a.counts),
  );
}
