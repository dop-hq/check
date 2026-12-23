/**
 * What `dop check` knows of the tools a run's parts run, one adapter each. The body, the progress,
 * the retry and the record ask an adapter and never compare its name; what the digest reads of a
 * tool's log and report is its reader (`caller/digest-readers.mjs`).
 */

import { playwrightAdapter } from "./playwright-adapter.mjs";
import { turboAdapter } from "./turbo-adapter.mjs";
import { vitestAdapter } from "./vitest-adapter.mjs";

/** @typedef {import("./run-progress.mjs").Part} Part */

/**
 * How an adapter is asked for a command.
 *
 * @typedef {object} CommandOptions
 * @property {boolean} configured - The project's own config reads `dop check`'s environment, so
 *   nothing is added for it
 * @property {string} [dir] - The folder of the runner files, default the one this file is in
 */

/**
 * A test of an ended run.
 *
 * @typedef {object} OutcomeTest
 * @property {string} id - `<file>::<name>`, `<file>::*` for a red file that names no red test; ` [<project>]`
 *   behind it where a framework runs one test once for each project
 * @property {string} file - Its file, as the framework's report names it
 * @property {string} lane - What a line of the flaky ledger calls its kind
 * @property {"passed" | "failed" | "skipped" | "unreached"} status - How it ended; `unreached` for one that
 *   was to run and did not, because another failed before it
 * @property {string} unit - What runs again when it is red, in a reader's words; tests of one unit run
 *   again together
 * @property {string[]} select - The arguments that select it alone, or with its whole unit
 */

/**
 * How a run of a framework ended, whatever its exit code says.
 *
 * @typedef {object} Outcome
 * @property {boolean} ended - It ran to its end, neither interrupted nor broken off
 * @property {string[]} problems - What went wrong outside every test
 * @property {OutcomeTest[]} tests - Its tests
 */

/**
 * What a framework that `dop check` starts itself can be asked for. Each command is a list of
 * arguments for Node.
 *
 * @typedef {object} Framework
 * @property {(argv: string[], options: CommandOptions & { counted: boolean }) => string[]} command -
 *   The whole run; `counted` when its progress is
 * @property {(argv: string[], select: string[], options: CommandOptions) => string[]} alone - The
 *   part of that run that {@link OutcomeTest.select} names
 * @property {(env: NodeJS.ProcessEnv) => boolean} owned - The caller around the run reads its outcome
 *   itself, and so retries it
 * @property {(places: { dir: string, runDir: string }) => { file: string, env: NodeJS.ProcessEnv }} leaves -
 *   Where the run leaves its outcome, and the environment that has it do so: `dir` is a folder of its
 *   own that goes when it is settled, `runDir` the run folder, empty for none
 * @property {(file: string) => Outcome | null} outcome - What that file says, null when the run left none
 * @property {(env: NodeJS.ProcessEnv, places: { dir: string }) => { file: string | null, env: NodeJS.ProcessEnv }} leavesAlone -
 *   The same for one unit run alone on one worker, in the environment of the run; without a file its
 *   exit code speaks for it
 */

/**
 * What a run's record says of a framework.
 *
 * @typedef {object} RecordBlock
 * @property {string} package - The package its version is read from
 * @property {readonly string[]} valueFlags - Its flags whose next argument is their value
 * @property {readonly string[]} selectionFlags - Those of them that select tests and configure nothing
 * @property {readonly string[]} envVars - The variables that configure it
 * @property {(cwd: string, overrides: string[]) => Promise<Record<string, unknown>>} read - Its
 *   configuration in a folder, with the flags of the call over it
 */

/**
 * Counts one part of a run from what the run writes.
 *
 * @typedef {object} Counter
 * @property {(line: string, inTests: boolean) => boolean} [line] - Reads a line of the output and says
 *   whether it was its own; `inTests` once a reporter counts, when a line can be a test's own output
 * @property {() => Part | null} part - What it counted, null before its part began
 * @property {() => { name: string, since: number, active: number }[]} [running] - The units that run now
 * @property {() => { file: string, name: string, at: number }[]} [reds] - Its red tests
 */

/**
 * What a counter is made with.
 *
 * @typedef {object} CounterTools
 * @property {string | null} file - The progress file a reporter writes
 * @property {() => number} clock - The clock
 * @property {(count: string) => void} mark - Notes that the part was seen, with its count as text
 */

/**
 * One tool.
 *
 * @typedef {object} Adapter
 * @property {string} counts - The key its progress is counted under
 * @property {"tasks" | "files" | "tests"} unit - What it counts; files come with their times from a
 *   reporter's progress file, which one adapter of a run writes
 * @property {string} lane - The lane its part shows as when the plan names none
 * @property {(tools: CounterTools) => Counter} counter - What counts it
 * @property {boolean} mixes - Its parts of one place run together and show as one lane
 * @property {import("./worker-count.mjs").Workers} [workers] - How its worker count follows from the
 *   workers the run holds
 * @property {boolean} records - A command of it leaves a `run.json` of its own
 * @property {(report: Record<string, any>) => { passed: number, total: number } | null} [tests] - The
 *   tests its JSON report counts, null for a report that is not its own
 * @property {RecordBlock} [record] - What a run's record says of it
 * @property {Framework} [framework] - Set when `dop check` can start it itself
 * @property {string} [prepare] - The shell command that readies a target for it, before its run starts
 */

/** The adapters by their name in a plan, in the order a progress line shows them. @type {Record<string, Adapter>} */
export const ADAPTERS = {
  turbo: turboAdapter,
  vitest: vitestAdapter,
  playwright: playwrightAdapter,
};

/** Whose configuration a record describes when the run is a script of the project's own. */
export const DESCRIBED = "vitest";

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
 * The frameworks a run sizes: the one `dop check` starts itself, or for a script of the project's own
 * each that takes its count from there.
 *
 * @param {string | null} id - The plan's `adapter`, null for a script of the project's own
 * @param {readonly string[]} [counted] - The keys the script counts under, default any
 * @returns {{ name: string, workers: import("./worker-count.mjs").Workers }[]} Each with its name
 */
export function sizedBy(id, counted) {
  return Object.entries(ADAPTERS).flatMap(([name, { workers, counts }]) =>
    workers &&
    (id === null
      ? workers.handed && (counted?.includes(counts) ?? true)
      : id === name)
      ? [{ name, workers }]
      : [],
  );
}
