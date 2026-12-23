/**
 * What crosses between the caller of a run and a repo's rules, as JSON (`docs/rules.md`
 * describes it): the rules answer `plan` with a {@link Plan}, and a {@link Result} with a
 * {@link Settlement}. The caller imports nothing that plans a kind, names its parts or decides a stamp.
 */

/** The version of the format; a side that reads another one stops. */
export const FORMAT_VERSION = 2;

/**
 * One part of a run, in the order a record lists them.
 *
 * @typedef {object} PlanPart
 * @property {string} name - Its name, which a body that takes parts is handed
 * @property {string} adapter - What it runs: `vitest`, `playwright` or `turbo` (`adapters.mjs`)
 * @property {string} lane - The lane it shows as while it runs
 * @property {boolean} certain - Whether its lane is known before the run started
 * @property {{ cpus: number }} [task] - Set when it runs in a task of its own on a target
 * @property {string} [skip] - Why the run leaves it out, when it does
 * @property {number} [total] - What it will count, when known
 * @property {Record<string, string>} [env] - The environment it needs where it runs
 */

/**
 * What the size of a run is read from: it is small while it names fewer files than the policy's
 * threshold, and takes the workers the policy names for its size.
 *
 * @typedef {object} PlanSize
 * @property {number | null} count - The files it runs, null when unknown before it starts
 * @property {boolean} wide - It is large whatever it counts
 * @property {"default" | "e2e"} below - The policy's threshold it is weighed by
 * @property {string} small - The policy's worker key of a small run
 * @property {string} large - The policy's worker key of a large run
 */

/**
 * What one call runs.
 *
 * @typedef {object} RunPlan
 * @property {number} version - {@link FORMAT_VERSION}
 * @property {string} kind - The run's kind, its route in the policy
 * @property {string} label - Its name in `dop-burst`'s list
 * @property {string} call - The call as a reader would type it
 * @property {string | null} task - The task it names
 * @property {string} cwd - The folder its body starts in, absolute
 * @property {string} project - The folder it starts in on a target, relative to the repo's root, empty
 *   for the root
 * @property {string[]} argv - The body's script, relative to the repo's root, and its arguments
 * @property {string[] | null} sentArgv - The body a target runs, null when no target may run it
 * @property {string | null} adapter - The framework the script is: the caller counts it and retries its
 *   red files; null for a script of the project's own, which does both itself
 * @property {boolean} configured - The framework's config reads `dop check`'s environment itself, so its
 *   reporters and its worker count are not added to the command
 * @property {{ here: boolean, there: boolean }} wrap - Where the caller wraps the body to leave a `run.json`
 * @property {import("./run-intent.mjs").Intent | null} [intent] - What the call expects of its result; only
 *   with an `adapter`, whose outcome is held against it
 * @property {string[] | null} [serve] - The command that gets the tests their server (`serve-tests.mjs`),
 *   started in the body's folder; only with an `adapter`, whose tests it runs beside
 * @property {string[] | null} files - The files it runs, null when it does not name them
 * @property {number | null} routeCount - The files its route is weighed by
 * @property {PlanSize} size - What its workers follow from
 * @property {boolean} shortCall - It is handed over in the short call, which bounds its wait
 * @property {number} budgetMs - The body's longest life once it holds its workers
 * @property {string | null} commit - The commit it checks out beside the repo, null for the checkout
 * @property {boolean} fresh - It runs although an ended run over the same content would answer
 * @property {boolean} takesParts - The body takes `--parts <name>,…` before its `--`
 * @property {boolean} partsMayStay - The policy may keep parts here while others run on a target
 * @property {PlanPart[]} parts - Its parts, in record order
 * @property {Record<string, string>} lanes - The lane of a Vitest project's files by the start of its name, `unit` for the rest
 * @property {string[]} notices - Log lines the handback repeats at its head
 */

/**
 * What a call that needs no run answers.
 *
 * @typedef {object} Answer
 * @property {number} version - {@link FORMAT_VERSION}
 * @property {{ exit: number, out: string, err: string }} answer - The exit code and what it prints
 */

/** @typedef {RunPlan | Answer} Plan */

/**
 * A part as a run's record names it.
 *
 * @typedef {object} Part
 * @property {string} name - Which part
 * @property {"here" | "target"} [where] - Where it ran, set when the run is recorded
 * @property {"green" | "red" | "skipped" | "not-run"} result - How it ended
 * @property {string} [by] - The call's flag or the machine's switch that skipped it, when one did
 * @property {number} [passed] - Tests that passed, when counted
 * @property {number} [total] - Tests that ran, when counted
 * @property {string[]} [retried] - Files red at first that were green alone
 * @property {string[]} [failed] - A Vitest part's failed files, present only when it ran to its end and named every failure
 */

/**
 * The checkout at a moment: HEAD, and whether the tree is clean.
 *
 * @typedef {{ head: string | null, clean: boolean }} Checkout
 */

/**
 * How a run ended, for the rules to settle.
 *
 * @typedef {object} Result
 * @property {number} version - {@link FORMAT_VERSION}
 * @property {RunPlan} plan - The plan the run started from
 * @property {string} root - The repo's root
 * @property {string} folder - The run folder, its log in `log.txt`
 * @property {"here" | "target"} at - Whether the body settled itself here or the run came home from a target
 * @property {number} code - The exit code of the whole run
 * @property {Part[]} parts - The parts of a run from a target, those kept here among them
 * @property {Checkout} before - The checkout when the run was asked for
 * @property {boolean} sameTree - The target tested the tree the checkout holds now
 * @property {boolean} otherTree - It tested another one
 * @property {boolean} localWait - The code is the local part's, which got no workers in time
 * @property {Record<string, unknown> | null} record - The `run.json` the body left, null for none
 */

/**
 * What the rules make of a result.
 *
 * @typedef {object} Settlement
 * @property {number} version - {@link FORMAT_VERSION}
 * @property {Record<string, unknown> | null} stamp - The stamp for `run.json`, null to leave it as it is
 * @property {string[]} log - Lines for the run's log
 * @property {string[]} digest - Lines for the digest, under its result
 */

/**
 * Read what the other side printed.
 *
 * @template {{ version: number }} T
 * @param {string} text - The JSON
 * @returns {T} The value
 * @throws {Error} When it is no JSON of this version
 */
export function readFormat(text) {
  const value = JSON.parse(text);
  if (value?.version !== FORMAT_VERSION)
    throw new Error(
      `the run format is version ${String(value?.version)}, not ${String(FORMAT_VERSION)}`,
    );
  return value;
}
