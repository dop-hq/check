import { join } from "node:path";
import process from "node:process";
import { bodySpec } from "./body-command.mjs";
import { bodyStart } from "../runner/burst-progress.mjs";
import { snapshot } from "./checkout-state.mjs";
import { BURST_RUN_ENV } from "../runner/grant-workers.mjs";
import { handBack } from "./hand-back.mjs";
import { packText } from "../runner/pack-argument.mjs";
import { makeRunFolder } from "./run-digest.mjs";
import { DEFAULT_WORKERS_WHY, defaultWorkers } from "./default-workers.mjs";
import { RUNNER_DIR } from "./ship-runner.mjs";
import { settleHere } from "./run-remote-settle.mjs";
import { runSize } from "./run-size.mjs";
import { startChild } from "../runner/start-child.mjs";

/**
 * Run one call without `dop-burst`, on a machine that is this run's alone (CI): the body starts at
 * once on the workers its kind and size name.
 *
 * @param {object} call - Run context from `runEntry`
 * @param {import("../runner/run-format.mjs").RunPlan} call.plan - What it runs
 * @param {string[]} call.rules - The command of the repo's rules
 * @param {boolean} call.digest - Whether `--digest` was requested
 * @param {string} call.root - Repo root
 * @param {NodeJS.ProcessEnv} call.env - Environment
 * @param {(text: string) => void} call.out - Stdout writer
 * @param {(text: string) => void} call.write - Stderr writer
 * @param {number} call.asked - Start of the call in ms
 * @param {(call: { command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv }) => Promise<number>} [call.run] - What
 *   starts the body (tests)
 * @returns {Promise<number>} The body's exit code
 */
export async function runDirect({
  plan,
  rules,
  digest,
  root,
  env,
  out,
  write,
  asked,
  run = startChild,
}) {
  const workers = defaultWorkers();
  const sized = runSize(plan.size, workers);
  const folder = digest
    ? makeRunFolder({ kind: plan.kind, cwd: plan.cwd, env })
    : null;
  const before = snapshot(root);
  const spec = {
    ...bodySpec({ plan, root, folder, digest, sized, budget: workers.budget }),
    fallback: DEFAULT_WORKERS_WHY,
  };
  // The artifacts and the workers of a `dop-burst` run around this one are not this run's.
  const { DOP_BURST_ARTIFACTS: _folder, [BURST_RUN_ENV]: _run, ...own } = env;
  const startedAt = Date.now();
  const code = await run({
    command: process.execPath,
    args: [join(RUNNER_DIR, "run-burst-body.mjs")],
    cwd: plan.cwd,
    env: {
      ...own,
      DOP_CHECK_SPEC: packText(JSON.stringify(spec)),
    },
  });
  if (folder)
    handBack({
      folder,
      plan,
      code,
      started: asked,
      bodyAt: bodyStart(folder, startedAt),
      env,
      out,
      lines: settleHere({
        plan,
        rules,
        code,
        folder,
        root,
        before,
        env,
        write,
      }),
    });
  return code;
}
