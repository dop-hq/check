import { appendFileSync } from "node:fs";
import process from "node:process";
import { OUTPUT_TEED_ENV, stdioFdsOf } from "./output-teed.mjs";
import {
  STALLED_EXIT,
  STALL_MS,
  WATCH_INTERVAL_MS,
  readProcTable,
  watchRun,
} from "./watch-run.mjs";

/** Grace between SIGTERM and SIGKILL to a stalled step's processes, in ms. */
const KILL_GRACE_MS = 10_000;

/**
 * Pids of a process and all its descendants.
 *
 * @param {{ pid: number, ppid: number }[]} table - Live processes
 * @param {number} root - Tree root
 * @returns {number[]} The root and every descendant
 */
function treePids(table, root) {
  const tree = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table)
      if (tree.has(p.ppid) && !tree.has(p.pid)) {
        tree.add(p.pid);
        grew = true;
      }
  }
  return [...tree];
}

/**
 * The line a stalled step prints before it ends.
 *
 * @param {object} run - The stalled run
 * @param {string} run.label - e.g. `e2e`
 * @param {string | null} [run.logFile] - Where its output was appended
 * @param {string | null} [run.runDir] - Its run folder
 * @param {number} [run.stallMs] - The idle limit that was crossed
 * @returns {string} The line, newline-ended
 */
export function stallMessage({ label, logFile, runDir, stallMs = STALL_MS }) {
  const log = logFile ?? "none (the output went to this run's stdout)";
  const folder = runDir ?? "none";
  return `${label}: stalled, no output and no CPU for ${Math.round(stallMs / 60_000)} min; log ${log}; run folder ${folder}; exit=${STALLED_EXIT} — a stall is not rerun unchanged\n`;
}

/**
 * Read a positive number from the environment.
 *
 * @param {string} name - Variable
 * @param {number} fallback - Default
 * @returns {number} The value
 */
function numberEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Whether a process is still there.
 *
 * @param {number} pid - Process id
 * @returns {boolean} True when signal 0 reaches it
 */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Watch a spawned child (stdout and stderr piped) and end its process tree on a stall: no output and
 * no CPU for {@link STALL_MS}.
 *
 * @remarks
 * The child's output goes on to this process and into the run's log, and its bytes count as growth of
 * the log. On a stall the pids of the tree are taken once, ended with SIGTERM and, after the grace, with
 * SIGKILL; `done` resolves only when they are gone, so a lock of the caller is not freed beside a
 * survivor. Only the tree of this child counts for CPU. `DOP_CHECK_STALL_MS` and
 * `DOP_CHECK_WATCH_INTERVAL_MS` shorten the limits.
 *
 * @param {import("node:child_process").ChildProcess} child - The step
 * @param {object} options - What to watch for
 * @param {string} options.label - e.g. `e2e`
 * @param {string | null} [options.runDir] - The run folder, named in the message
 * @param {string | null} [options.logFile] - Where to append the output; skipped
 *   when {@link OUTPUT_TEED_ENV} already names it (a parent appends it)
 * @param {number} [options.intervalMs] - Sampling interval
 * @param {number} [options.stallMs] - Idle limit
 * @param {number} [options.killGraceMs] - SIGTERM to SIGKILL
 * @param {(text: string) => void} [options.write] - Where the stall message goes
 * @returns {{ done: Promise<number>, stalled: () => boolean }} `done` resolves
 *   with the child's exit code, {@link STALLED_EXIT} when the watchdog ended it
 */
export function guardChild(
  child,
  {
    label,
    runDir = null,
    logFile = null,
    intervalMs = numberEnv("DOP_CHECK_WATCH_INTERVAL_MS", WATCH_INTERVAL_MS),
    stallMs = numberEnv("DOP_CHECK_STALL_MS", STALL_MS),
    killGraceMs = KILL_GRACE_MS,
    write = (text) => process.stderr.write(text),
  },
) {
  let bytes = 0;
  let stalled = false;
  /** @type {Promise<unknown>} */
  let killed = Promise.resolve();
  // Appending to a log this process writes through stdio would interleave with that
  // descriptor's own offset.
  const append =
    logFile &&
    process.env[OUTPUT_TEED_ENV] !== logFile &&
    stdioFdsOf(logFile).length === 0;
  /** @param {NodeJS.WriteStream} sink */
  const carry = (sink) => (/** @type {Buffer} */ chunk) => {
    bytes += chunk.length;
    sink.write(chunk);
    if (append) {
      try {
        appendFileSync(logFile, chunk);
      } catch {
        // The log is a convenience; the run goes on without it.
      }
    }
  };
  child.stdout?.on("data", carry(process.stdout));
  child.stderr?.on("data", carry(process.stderr));
  const pid = child.pid;
  const stopWatch = pid
    ? watchRun({
        pid,
        logSize: () => bytes,
        intervalMs,
        stallMs,
        onStall: () => {
          stalled = true;
          write(stallMessage({ label, logFile, runDir, stallMs }));
          const pids = treePids(readProcTable(), pid);
          const signalAll = (/** @type {NodeJS.Signals} */ signal) => {
            for (const p of pids) {
              try {
                process.kill(p, signal);
              } catch {
                // Already gone.
              }
            }
          };
          signalAll("SIGTERM");
          killed = new Promise((resolve) => {
            const until = Date.now() + killGraceMs;
            let killedHard = false;
            const poll = setInterval(() => {
              const left = pids.some(alive);
              if (!left || Date.now() >= until + killGraceMs) {
                clearInterval(poll);
                resolve(undefined);
              } else if (!killedHard && Date.now() >= until) {
                killedHard = true;
                signalAll("SIGKILL");
              }
            }, 50);
          });
        },
      })
    : () => {};
  const done = new Promise((resolve) => {
    let settled = false;
    const settle = (/** @type {number} */ code) => {
      if (settled) return;
      settled = true;
      stopWatch();
      void killed.then(() => resolve(stalled ? STALLED_EXIT : code));
    };
    child.on("error", () => settle(1));
    // A leftover grandchild may hold the pipes open past the exit: do not wait for it.
    child.on("exit", (code, signal) => {
      const result = code ?? (signal ? 128 : 1);
      setTimeout(() => settle(result), 1000).unref();
      child.on("close", () => settle(result));
    });
  });
  return { done, stalled: () => stalled };
}
