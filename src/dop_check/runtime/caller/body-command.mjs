import { join } from "node:path";
import { countedParts } from "./plan-lanes.mjs";

/** @typedef {import("../runner/run-format.mjs").RunPlan} RunPlan */

/**
 * A body's script and arguments for Node on this machine.
 *
 * @param {string} root - The repo root
 * @param {string[]} argv - The plan's `argv` or `sentArgv`, its script relative to the root
 * @returns {string[]} The arguments, the script's path absolute
 */
export function bodyArgs(root, [script = "", ...args]) {
  return [join(root, script), ...args];
}

/**
 * What `run-burst-body.mjs` reads to run one call: the same for a run `dop-burst` starts and
 * for one that starts directly.
 *
 * @param {object} call - The call
 * @param {RunPlan} call.plan - Its plan
 * @param {string} call.root - The repo root
 * @param {string | null} call.folder - Its run folder, null for none
 * @param {boolean} call.digest - Whether its output goes to the folder's log
 * @param {{ need: number, key: string }} call.sized - The workers it takes and their policy key
 * @param {number} call.budget - The machine's workers
 * @returns {Record<string, unknown>} The spec
 */
export function bodySpec({ plan, root, folder, digest, sized, budget }) {
  return {
    kind: plan.kind,
    cwd: plan.cwd,
    root,
    command: process.execPath,
    args: bodyArgs(root, plan.argv),
    folder: folder ?? "",
    digest,
    need: sized.need,
    budget,
    sizeKey: sized.key,
    historyKey: plan.label,
    adapter: plan.adapter,
    configured: plan.configured,
    expect: countedParts(plan.parts.filter((p) => !p.task)),
    wrap: plan.wrap.here,
    commitRun: plan.commit !== null,
    lanes: plan.lanes,
    ...intentOf(plan),
  };
}

/**
 * The intent of a plan as a body holds its run against it.
 *
 * @param {Pick<RunPlan, "intent" | "files">} plan - The plan
 * @returns {{ intent?: import("../runner/run-intent.mjs").Intent }} The intent with the files the run
 *   names, nothing for a call that says none
 */
export function intentOf({ intent, files }) {
  return intent ? { intent: { ...intent, files } } : {};
}
