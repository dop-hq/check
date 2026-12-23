import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digestText, leaveDigest } from "./run-digest.mjs";

/**
 * Where a call runs and why, as its route line and its run card say it.
 *
 * @typedef {{ to: string, why: string, profile: string }} Route
 */

/**
 * The card's route line, from the route the call said.
 *
 * @param {Route | undefined} route - The call's route, nothing for none
 * @returns {string} The line, empty for none
 */
function routeCard(route) {
  return route ? `route:      ${route.to} (${route.why})\n` : "";
}

/**
 * Print the digest of a `--digest` run and leave it in the run folder.
 *
 * @param {{ folder: string, plan: import("../runner/run-format.mjs").RunPlan, code: number, started: number,
 *   bodyAt: number, env: NodeJS.ProcessEnv, out: (text: string) => void, lines: string[],
 *   head?: string, route?: Route }} run - The run; `lines` are the rules' own under the result, `head`
 *   opens the handback (a remote run's address), `route` goes on the card of a run that said one
 */
export function handBack({
  head = "",
  route,
  folder,
  plan,
  code,
  started,
  bodyAt,
  env,
  out,
  lines,
}) {
  const ended = Date.now();
  let log = "";
  try {
    log = readFileSync(join(folder, "log.txt"), "utf8");
  } catch {
    // the body never started
  }
  let sha = "none";
  try {
    sha = execFileSync(
      "git",
      ["-C", plan.cwd, "rev-parse", "--short", "HEAD"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    // no checkout: no sha
  }
  // A run of a commit names the sha it tests: the pult tells it from a plain run by this line.
  const commitLine = plan.commit === null ? "" : `commit:     ${plan.commit}\n`;
  const session = env["CLAUDE_CODE_SESSION_ID"];
  const common = {
    command: plan.call,
    folder,
    sha,
    code,
    wallMs: ended - bodyAt,
    waitedMs: bodyAt - started,
    log,
    lines,
    ...(session ? { session } : {}),
  };
  leaveDigest(folder, {
    card: `session:    ${session ?? "none"}\nstarted:    ${new Date(started).toISOString()}\nworktree:   ${plan.cwd}   HEAD: ${sha}\ncommand:    ${plan.call}\nexit:       ${String(code)}\n${commitLine}${routeCard(route)}`,
    handback: head + digestText({ ...common, all: true }),
  });
  out(head + digestText(common));
}
