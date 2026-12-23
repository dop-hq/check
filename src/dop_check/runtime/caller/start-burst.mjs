import { spawnSync } from "node:child_process";
import process from "node:process";
import { startChild } from "../runner/start-child.mjs";

/**
 * The `dop-burst` binary name or path for this environment.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @returns {string} Binary name or path
 */
function burstBin(env = process.env) {
  return env["DOP_BURST_BIN"] || "dop-burst";
}

/**
 * Start `dop-burst` on this process's streams and wait for it.
 *
 * @param {string[]} args - CLI arguments
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, output?: string }} options - Where it runs, and the
 *   file that takes its stdout, the output of the command; what `dop-burst` says itself is on stderr
 * @returns {Promise<number>} Exit code
 */
export function runBurst(args, { cwd, env, output }) {
  // The run folder of a run around this one is not this run's.
  const { DOP_BURST_ARTIFACTS: _folder, ...own } = env;
  return startChild({
    command: burstBin(env),
    args,
    cwd,
    env: own,
    ...(output ? { output } : {}),
    name: "burst",
  });
}

/**
 * Invoke `dop-burst` synchronously and capture its output.
 *
 * @param {string[]} args - CLI arguments
 * @param {{ cwd?: string, env: NodeJS.ProcessEnv }} options - Call options
 * @returns {{ code: number, stdout: string, stderr: string }} Exit code and output
 */
export function burstSync(args, { cwd, env }) {
  const r = spawnSync(burstBin(env), args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    code: r.error ? 127 : (r.status ?? 1),
    stdout: r.stdout ?? "",
    stderr: r.error ? r.error.message : (r.stderr ?? ""),
  };
}

/**
 * Quote a word for a shell.
 *
 * @param {string} word - The word
 * @returns {string} The word in single quotes
 */
export function shellQuote(word) {
  return `'${word.replaceAll("'", "'\\''")}'`;
}
