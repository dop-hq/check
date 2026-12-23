import { spawnSync } from "node:child_process";
import { REMOTE_FAILED_EXIT } from "../runner/remote-result.mjs";
import { adapterOf, frameworkOf } from "../runner/adapters.mjs";
import { isCommand } from "./find-project.mjs";
import { FORMAT_VERSION, readFormat } from "../runner/run-format.mjs";
import { assertIntent } from "../runner/run-intent.mjs";

/** Exit code of a call nobody can read (EX_USAGE). */
export const USAGE_EXIT = 64;

/** The most a rule command may print: a plan names every test file of a wide run. */
const MAX_ANSWER_BYTES = 64 * 1024 * 1024;

/**
 * Call the rules' command.
 *
 * @param {string[]} rules - The command
 * @param {string[]} args - Its verb and arguments
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, input?: string }} options - Where it runs, and its stdin
 * @returns {{ status: number | null, stdout: string, stderr: string, error?: Error }} How it ended
 */
function callRules([command = "", ...own], args, { cwd, env, input = "" }) {
  return spawnSync(command, [...own, ...args], {
    cwd,
    env,
    encoding: "utf8",
    input,
    maxBuffer: MAX_ANSWER_BYTES,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/**
 * Check that this version has every adapter a plan names and can hold the run against its intent,
 * before anything starts.
 *
 * @param {import("../runner/run-format.mjs").Plan} plan - The plan
 * @returns {import("../runner/run-format.mjs").Plan} The same plan
 * @throws {Error} When it cannot
 */
function knownPlan(plan) {
  if ("answer" in plan) return plan;
  frameworkOf(plan.adapter);
  for (const part of plan.parts) adapterOf(part.adapter);
  if (plan.serve && !isCommand(plan.serve))
    throw new Error("«serve» is a command, one text for each word");
  if (plan.serve && plan.adapter === null)
    throw new Error("a script of the project's own starts its server itself");
  if (plan.intent) {
    assertIntent(plan.intent);
    if (plan.adapter === null)
      throw new Error(
        "an intent needs an adapter, whose outcome it is held against",
      );
  }
  return plan;
}

/**
 * Ask a repo's rules what a call runs.
 *
 * @param {string[]} rules - The rules' command, called with `plan`
 * @param {string[]} call - The kind and its arguments
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, write: (text: string) => void }} options - The
 *   caller's folder, the environment, and where a failed command is said
 * @returns {import("../runner/run-format.mjs").Plan | { failed: number }} The plan, or the exit code
 *   of a call that has none: nothing runs then
 */
export function askPlan(rules, call, { cwd, env, write }) {
  const r = callRules(rules, ["plan", ...call], { cwd, env });
  if (r.stderr) write(r.stderr);
  if (r.status === USAGE_EXIT) return { failed: USAGE_EXIT };
  try {
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`exit ${String(r.status)}`);
    return knownPlan(readFormat(r.stdout));
  } catch (error) {
    write(
      `run: the rules gave no plan, nothing ran: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return { failed: REMOTE_FAILED_EXIT };
  }
}

/**
 * Ask a repo's rules to settle a run: their command reads the result on stdin and prints the
 * settlement (`run-format.mjs`).
 *
 * @param {string[]} rules - The rules' command, called with `settle`
 * @param {Omit<import("../runner/run-format.mjs").Result, "version">} result - How the run ended
 * @param {{ env: NodeJS.ProcessEnv, write?: (text: string) => void }} options - Environment, and
 *   where a failed command is said
 * @returns {import("../runner/run-format.mjs").Settlement | null} The settlement, null when the rules gave none
 */
export function askSettle(
  rules,
  result,
  { env, write = (text) => process.stderr.write(text) },
) {
  const r = callRules(rules, ["settle"], {
    cwd: result.root,
    env,
    input: JSON.stringify({ version: FORMAT_VERSION, ...result }),
  });
  if (r.stderr) write(r.stderr);
  try {
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`exit ${String(r.status)}`);
    return /** @type {import("../runner/run-format.mjs").Settlement} */ (
      readFormat(r.stdout)
    );
  } catch (error) {
    write(
      `run: the rules did not settle this run: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return null;
  }
}
