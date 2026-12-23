import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import process from "node:process";

/** The number of each signal a run is ended with; any other counts as `SIGKILL`. */
const SIGNAL_NUMBER = /** @type {Record<string, number>} */ ({
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
});

/**
 * Start a command, hand it the termination signals this process gets, and resolve with its exit
 * code (128 + the signal when a signal ended it).
 *
 * @param {{ command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, log?: string, output?: string, name?: string }} call - The
 *   command; `log` takes its stdout and stderr, `output` its stdout alone, else it has this process's
 *   streams; `name` says who could not start it
 * @returns {Promise<number>} Its exit code, 1 when it could not be started
 */
export function startChild({
  command,
  args,
  cwd,
  env,
  log,
  output,
  name = "run",
}) {
  return new Promise((resolve) => {
    const file = log ?? output;
    const fd = file ? openSync(file, "a") : null;
    /** @type {import("node:child_process").StdioOptions} */
    const stdio =
      fd === null ? "inherit" : ["ignore", fd, log ? fd : "inherit"];
    const child = spawn(command, args, { cwd, env, stdio });
    const signals = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
    const forward = (/** @type {NodeJS.Signals} */ s) => child.kill(s);
    for (const s of signals) process.on(s, forward);
    const done = (/** @type {number} */ code) => {
      if (fd !== null) closeSync(fd);
      for (const s of signals) process.off(s, forward);
      resolve(code);
    };
    child.on("error", (err) => {
      process.stderr.write(`${name}: ${err.message}\n`);
      done(1);
    });
    child.on("exit", (code, sig) =>
      done(code ?? 128 + (sig ? (SIGNAL_NUMBER[sig] ?? 9) : 0)),
    );
  });
}
