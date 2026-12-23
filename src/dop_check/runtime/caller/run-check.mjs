import process from "node:process";
import { askPlan } from "./ask-rules.mjs";
import { runPlan } from "./run-burst.mjs";
import { runDirect } from "./run-direct.mjs";

/**
 * Read a call: the flags of `dop check` among its arguments, and the rest, which is the rules' to read.
 *
 * @param {string[]} argv - The kind and its arguments
 * @param {boolean} [byDefault] - Whether a call that says nothing of it gets a digest
 * @returns {{ call: string[], digest: boolean, ignoreSlots: boolean, fresh: boolean }} The call
 */
export function readCall(argv, byDefault = false) {
  const stop = argv.includes("--") ? argv.indexOf("--") : argv.length;
  const own = argv.slice(0, stop);
  const has = (/** @type {string} */ flag) => own.includes(flag);
  return {
    call: [
      ...own.filter((a) => !FLAGS.includes(a)),
      ...argv.slice(stop),
    ],
    digest: has("--digest") || (byDefault && !has("--log")),
    ignoreSlots: has("--ignore-slots"),
    fresh: has("--fresh"),
  };
}

/** The flags of `dop check` itself, which the rules never see. */
const FLAGS = ["--digest", "--log", "--ignore-slots", "--fresh"];

/**
 * Whether a call starts its body at once, without `dop-burst`: on CI, whose machine is this run's
 * alone, and where `DOP_CHECK_DIRECT` says so.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @returns {boolean} True when `dop-burst` is left out
 */
function startsDirect(env) {
  const own = env["DOP_CHECK_DIRECT"] || env["CI"] || "";
  return !["", "0", "false"].includes(own);
}

/**
 * Run one call: the project's rules plan it, `dop-burst` queues and routes it, or its body starts at
 * once.
 *
 * @param {string[]} argv - The kind and its arguments
 * @param {object} project - Whose tests it runs
 * @param {string[]} project.rules - The command of its rules
 * @param {string} project.root - Its folder, absolute
 * @param {NodeJS.ProcessEnv} [project.env] - Environment
 * @param {string} [project.cwd] - The caller's folder
 * @param {boolean} [project.digest] - Whether a call gets a digest unless it says `--log`; else only
 *   one that says `--digest`
 * @param {(text: string) => void} [project.out] - Stdout writer
 * @param {(text: string) => void} [project.write] - Stderr writer
 * @returns {Promise<number>} The exit code
 */
export async function runCheck(
  argv,
  {
    rules,
    root,
    env = process.env,
    cwd = process.cwd(),
    digest: byDefault = false,
    out = (text) => process.stdout.write(text),
    write = (text) => process.stderr.write(text),
  },
) {
  const { call, digest, ignoreSlots, fresh } = readCall(argv, byDefault);
  const asked = Date.now();
  const plan = askPlan(rules, call, { cwd, env, write });
  if ("failed" in plan) return plan.failed;
  if ("answer" in plan) {
    if (plan.answer.err) write(plan.answer.err);
    if (plan.answer.out) out(plan.answer.out);
    return plan.answer.exit;
  }
  const run = { plan, rules, digest, root, env, out, write, asked };
  return startsDirect(env)
    ? runDirect(run)
    : runPlan({ ...run, ignoreSlots, fresh });
}
