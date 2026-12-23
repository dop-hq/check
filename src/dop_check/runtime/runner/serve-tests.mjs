/**
 * The server a run's tests need, started by a command of the project's own once the run holds its
 * workers. Building, ports and how many servers there are is all the command's; it says in one line
 * of JSON what the tests have to know, and runs until the last of them has ended.
 */

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { FORMAT_VERSION } from "./run-format.mjs";
import { noteError } from "./run-result.mjs";

/** The variable that tells the command how many workers the tests run on. */
export const SERVE_WORKERS_ENV = "DOP_CHECK_SERVE_WORKERS";

/** The run folder's file that takes what the command prints. */
export const SERVE_LOG = "serve.log";

/** How long the command may take until its tests can start, in ms: it may build first. */
const READY_MS = 10 * 60_000;

/** The variable that sets another time than {@link READY_MS}. */
const READY_ENV = "DOP_CHECK_SERVE_TIMEOUT_MS";

/** How long the output of an ended server may take to arrive, in ms. */
const PIPE_GRACE_MS = 1_000;

/** How much of what the command printed last a failure repeats, in lines. */
const TAIL_LINES = 12;

/**
 * What the command says once its server is up.
 *
 * @typedef {object} Served
 * @property {number} version - {@link FORMAT_VERSION}
 * @property {Record<string, string>} env - The environment of the tests
 * @property {number} [workers] - The workers the server carries, when they are fewer than it was told
 */

/** Why the tests got no server, in the words the caller sees. */
class ServeError extends Error {}

/**
 * Read a line the command printed.
 *
 * @param {string} line - The line
 * @returns {Served | null} What it says, null for any other output
 * @throws {ServeError} When it is meant to be the answer and cannot be read
 */
export function readServed(line) {
  if (!line.startsWith("{")) return null;
  let said;
  try {
    said = JSON.parse(line);
  } catch {
    return null;
  }
  if (!("version" in said && "env" in said)) return null;
  const { version, env, workers } = said;
  if (version !== FORMAT_VERSION)
    throw new ServeError(
      `its answer is version ${String(version)}, not ${String(FORMAT_VERSION)}`,
    );
  if (
    env === null ||
    typeof env !== "object" ||
    !Object.values(env).every((value) => typeof value === "string")
  )
    throw new ServeError("«env» of its answer holds a text for each name");
  if (workers !== undefined && !(Number.isInteger(workers) && workers > 0))
    throw new ServeError("«workers» of its answer is a number of 1 or more");
  return said;
}

/**
 * A server that runs, or that is still coming up.
 *
 * @typedef {object} Server
 * @property {Promise<Served>} ready - What it said; it fails with a {@link ServeError}
 * @property {() => boolean} over - Whether it ended by itself
 * @property {() => string} tail - What it printed last
 * @property {() => Promise<void>} stop - Ends its process group and waits for that
 */

/**
 * Start the command.
 *
 * @param {readonly string[]} command - The command
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, print: (text: string) => void, readyMs: number }} options -
 *   Where it runs, its environment, where its output goes and how long it may take
 * @returns {Server} The server
 */
function startServer(command, { cwd, env, print, readyMs }) {
  // Its own process group, so what it starts ends with it.
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "serve-guard.mjs"), ...command],
    { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true },
  );
  let stopped = false;
  let over = false;
  let last = "";
  const heard = (/** @type {string} */ text) => {
    last = (last + text)
      .split("\n")
      .slice(-TAIL_LINES - 1)
      .join("\n");
    print(text);
  };
  child.stderr.setEncoding("utf8").on("data", heard);
  child.stdout.setEncoding("utf8").on("data", heard);
  // A guard that is gone already takes no word of the end.
  child.stdin.on("error", () => {});
  /** @type {Promise<void>} */
  const closed = new Promise((resolve) => {
    child.on("exit", () => {
      over = !stopped;
      // A process that left the group may hold the pipes open: what they said so far is enough.
      child.on("close", () => resolve());
      setTimeout(resolve, PIPE_GRACE_MS).unref();
    });
    child.on("error", () => resolve());
  });
  /** @type {Promise<Served>} */
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new ServeError(
            `it did not say that it is up within ${String(readyMs / 1000)} s`,
          ),
        ),
      readyMs,
    );
    let rest = "";
    let answered = false;
    child.stdout.on("data", (/** @type {string} */ text) => {
      if (answered) return;
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      try {
        for (const line of lines) {
          const said = readServed(line.trim());
          if (!said) continue;
          answered = true;
          clearTimeout(timer);
          resolve(said);
          return;
        }
      } catch (error) {
        reject(error);
      }
    });
    child.on("error", (error) => reject(new ServeError(error.message)));
    void closed.then(() => {
      clearTimeout(timer);
      reject(new ServeError("it ended before it said that it is up"));
    });
  });
  return {
    ready,
    over: () => over,
    tail: () => last.trimEnd(),
    async stop() {
      stopped = true;
      // The guard ends the group; the end of its stdin does so only when this process is killed.
      child.kill("SIGTERM");
      await closed;
    },
  };
}

/**
 * Run the tests with their server around them. Without a server that comes up nothing is tested, and
 * with one that ends too early no result counts: both leave an error in the run's record.
 *
 * @param {object} call - The run
 * @param {readonly string[] | null | undefined} call.serve - The command, none for a run without a server
 * @param {string} call.cwd - The folder the tests start in, and the command too
 * @param {NodeJS.ProcessEnv} call.env - The environment of the tests
 * @param {string | undefined} call.workersEnv - The variable their worker count reaches them in
 * @param {string} call.runDir - The run folder, empty for none
 * @param {(text: string) => void} call.write - Where the run says how the server fares
 * @param {(env: NodeJS.ProcessEnv) => Promise<number>} run - Runs the tests in an environment
 * @param {() => Promise<unknown>} [unserved] - Leaves the record of a run that never started
 * @returns {Promise<number>} The exit code of the tests, 1 where the server failed them, 128 and the
 *   signal where one ended the run before they started
 */
export async function runServed(
  { serve, cwd, env, workersEnv, runDir, write },
  run,
  unserved = async () => {},
) {
  if (!serve) return run(env);
  /** @type {NodeJS.Signals | null} */
  let signal = null;
  const signals = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
  /** @type {(value: null) => void} */
  let interrupt = () => {};
  const interrupted = new Promise(
    (/** @type {(value: null) => void} */ resolve) => {
      interrupt = resolve;
    },
  );
  const onSignal = (/** @type {NodeJS.Signals} */ s) => {
    signal ??= s;
    interrupt(null);
  };
  for (const s of signals) process.on(s, onSignal);

  // A machine that neither granted workers nor is the run's alone: one, for the server and its tests.
  const workers = workersEnv ? env[workersEnv] || "1" : undefined;
  const print = (/** @type {string} */ text) => {
    if (runDir) appendFileSync(join(runDir, SERVE_LOG), text);
    else process.stderr.write(text);
  };
  const started = Date.now();
  const server = startServer(serve, {
    cwd,
    env: { ...env, ...(workers ? { [SERVE_WORKERS_ENV]: workers } : {}) },
    print,
    readyMs: Number(env[READY_ENV]) || READY_MS,
  });
  const failed = (/** @type {string} */ what, /** @type {string} */ why) => {
    noteError(runDir, `${what}: ${why}`);
    const last = server.tail();
    write(
      `SERVE ERROR (${what}): ${serve.join(" ")}: ${why}${runDir ? `, see ${SERVE_LOG}` : ""}\n${last ? `${last.replace(/^/gm, "  | ")}\n` : ""}`,
    );
  };
  try {
    let served;
    try {
      served = await Promise.race([server.ready, interrupted]);
    } catch (error) {
      if (!(error instanceof ServeError)) throw error;
      failed("no test ran", error.message);
      await unserved();
      return 1;
    }
    if (served === null || signal) {
      noteError(runDir, `no test ran: ${String(signal)}`);
      await unserved();
      return 128 + (constants.signals[signal ?? "SIGTERM"] ?? 0);
    }
    const count =
      workers && served.workers
        ? String(Math.min(Number(workers), served.workers))
        : workers;
    write(
      `serve: up after ${((Date.now() - started) / 1000).toFixed(1)} s${count ? `, for ${count} ${count === "1" ? "worker" : "workers"}` : ""}\n`,
    );
    const code = await run({
      ...env,
      ...served.env,
      ...(workersEnv && count ? { [workersEnv]: count } : {}),
    });
    if (!server.over()) return code;
    failed("the server ended before its tests", "no result counts");
    return code || 1;
  } finally {
    await server.stop();
    for (const s of signals) process.off(s, onSignal);
  }
}
