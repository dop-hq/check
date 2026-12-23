import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import process from "node:process";

/**
 * Start a command, hand it the termination signals this process gets, and resolve with its exit
 * code (128 + the signal when a signal ended it).
 *
 * @param {{ command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, log?: string, name?: string }} call - The
 *   command; `log` takes its stdout and stderr, else it has this process's streams; `name` says who
 *   could not start it
 * @returns {Promise<number>} Its exit code, 1 when it could not be started
 */
export function startChild({ command, args, cwd, env, log, name = "run" }) {
  return new Promise((resolve) => {
    const fd = log ? openSync(log, "a") : null;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: fd !== null ? ["ignore", fd, fd] : "inherit",
    });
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
    child.on("exit", (code, sig) => {
      const n = sig ? ({ SIGINT: 2, SIGHUP: 1, SIGTERM: 15 }[sig] ?? 9) : 0;
      done(code ?? 128 + n);
    });
  });
}
