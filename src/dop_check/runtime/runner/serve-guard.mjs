/**
 * Holds a project's server: `node serve-guard.mjs <command…>`, started as the leader of a process group
 * of its own. The group ends when the run signals this process, and when its stdin closes: that is the
 * end of a run that was killed, so no server outlives its run.
 */

import { spawn } from "node:child_process";
import process from "node:process";

/** How long the group has to end by itself, in ms. */
const GRACE_MS = 5_000;

const [command = "", ...args] = process.argv.slice(2);
let ending = false;

/** End the whole group, this process with it. */
function end() {
  if (ending) return;
  ending = true;
  process.kill(-process.pid, "SIGTERM");
  setTimeout(kill, GRACE_MS);
}
const kill = () => process.kill(-process.pid, "SIGKILL");

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
  process.on(signal, () => end());
process.stdin.on("end", end).on("error", end).resume();

const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] });
child.on("error", (error) => {
  process.stderr.write(`${command}: ${error.message}\n`, () => kill());
});
child.on("exit", (code, signal) => {
  // What it leaves running belongs to the group and goes with it.
  if (ending) kill();
  else
    process.stderr.write(
      `the server's command ended with ${signal ?? `exit ${String(code)}`}\n`,
      () => kill(),
    );
});
