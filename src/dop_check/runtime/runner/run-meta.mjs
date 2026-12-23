#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, cpus } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.mjs";

const toolsDir = dirname(fileURLToPath(import.meta.url));
const SAMPLE_INTERVAL_S = 5;
const SCHEMA = 1;

/**
 * Run a command and return its trimmed stdout; any failure gives `fallback`.
 *
 * @param {string} cmd - Binary
 * @param {string[]} args - Args
 * @param {string} [cwd] - Working directory
 * @param {string | null} [fallback] - Value on failure
 * @returns {string | null} Output or the fallback
 */
function sh(cmd, args, cwd, fallback = null) {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      // `git status` lists every untracked file: a big tree passes the 1 MB default.
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    return fallback;
  }
}

/**
 * Whether a checkout holds changes beside its commit, tracked or untracked: a run over it tests
 * content no commit holds, so no later run of the same commit may stand in for it.
 *
 * @param {string} cwd - Where the run runs
 * @returns {boolean | null} True when it does, false when clean, null where git cannot tell
 */
export function treeDirty(cwd) {
  const status = sh("git", ["status", "--porcelain"], cwd);
  return status === null ? null : status !== "";
}

/**
 * The tree state a run records: what its reading said, if the commit is still the one it was
 * read on; a run whose commit moved since leaves it unknown.
 *
 * @param {{ head: string | null, dirty: boolean | null }} read - The commit and the tree state read together
 * @param {string | null} head - The commit at the run's end
 * @returns {boolean | null} The state, null when unknown
 */
export function treeOfCommit(read, head) {
  return read.head !== null && read.head === head ? read.dirty : null;
}

/**
 * Read a /proc file, or undefined where /proc is missing or unreadable.
 *
 * @param {string} path - File under /proc
 * @returns {string | undefined} Contents
 */
function proc(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Load averages and available memory right now; fields are null off Linux.
 *
 * @returns {{ load1: number | null, load5: number | null, load15: number | null, mem_avail_mb: number | null }}
 *   The snapshot
 */
function loadSnapshot() {
  const [l1 = NaN, l5 = NaN, l15 = NaN] = (proc("/proc/loadavg") ?? "")
    .split(" ")
    .map(Number);
  const avail = /^MemAvailable:\s+(\d+)/m.exec(proc("/proc/meminfo") ?? "");
  return {
    load1: Number.isFinite(l1) ? l1 : null,
    load5: Number.isFinite(l5) ? l5 : null,
    load15: Number.isFinite(l15) ? l15 : null,
    mem_avail_mb: avail ? Math.floor(Number(avail[1]) / 1024) : null,
  };
}

/**
 * Pids of this process and everything below it, read from /proc.
 *
 * @returns {Set<number>} Own process tree
 */
function ownTree() {
  const children = new Map();
  try {
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      const stat = proc(`/proc/${entry}/stat`);
      // The comm field may hold spaces/parens; ppid follows the last `)`.
      const ppid = stat
        ? Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])
        : NaN;
      if (Number.isNaN(ppid)) continue;
      children.set(ppid, [...(children.get(ppid) ?? []), Number(entry)]);
    }
  } catch {
    // No /proc: the tree is just this process.
  }
  const tree = new Set([process.pid]);
  for (const pid of tree)
    for (const kid of children.get(pid) ?? []) tree.add(kid);
  return tree;
}

/**
 * How many test processes (playwright / vitest) run beside this one: the
 * command lines `pgrep -f` matches, minus this run's own process tree and
 * the wrapper shells whose command line merely names the tool.
 *
 * @returns {number | null} Count, null when pgrep is unavailable
 */
function concurrentRuns() {
  let out;
  try {
    out = execFileSync("pgrep", ["-f", "playwright test|vitest"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    // pgrep exits 1 when nothing matches: zero concurrent runs, not unknown.
    return /** @type {{ status?: number }} */ (error).status === 1 ? 0 : null;
  }
  const own = ownTree();
  return out
    .split("\n")
    .map(Number)
    .filter((pid) => pid && !own.has(pid) && pid !== process.ppid).length;
}

/**
 * Who holds a lock directory: the holder pid and its working directory.
 *
 * @param {string} lockDir - Lock directory
 * @returns {string | null} `pid <n> (<cwd>)`, or null when nobody holds it
 */
function lockHolder(lockDir) {
  try {
    const { pid } = JSON.parse(
      readFileSync(join(lockDir, "holder.json"), "utf8"),
    );
    let cwd = "";
    try {
      cwd = ` (${readlinkSync(`/proc/${pid}/cwd`)})`;
    } catch {
      // Holder already gone or foreign.
    }
    return `pid ${String(pid)}${cwd}`;
  } catch {
    return null;
  }
}

/**
 * Begin recording a test run into `runDir`: starts the load sampler and, when
 * the process exits for any reason (normal end, `process.exit`, uncaught
 * error), stops the sampler and writes `run.json`. A signal that would kill
 * node without an `exit` event is the caller's to turn into `process.exit`.
 *
 * Nothing in here may fail the run: every probe falls back to null.
 *
 * @param {{ runDir: string, kind: string, command: string, filter: string | null,
 *   specs: string[], workers: number | string | null, cwd: string, lockDir?: string,
 *   finalize?: (exitCode: number) => Record<string, unknown>,
 *   unmeasured?: string[], env?: Record<string, unknown> }} options - What the run is
 * @returns {{ phase: (name: string) => void,
 *   lockWaiting: (holder?: string) => void }} Marks a phase boundary; flags
 *   that the lock was busy and by whom (`holder`, else read from `lockDir`)
 */
export function startRunMeta(options) {
  const { runDir, cwd } = options;
  const started = Date.now();
  const startLoad = { ...loadSnapshot(), concurrent_runs: concurrentRuns() };
  const readTree = () => ({
    head: sh("git", ["rev-parse", "HEAD"], cwd),
    dirty: treeDirty(cwd),
  });
  // Read again once the lock wait ends: what the run tests is the tree its setup found.
  let tree = readTree();
  const lock = {
    waited: false,
    wait_ms: 0,
    holder: /** @type {string | null} */ (null),
  };
  /** @type {Record<string, number | null>} */
  const phases = {
    lock_wait: null,
    setup: null,
    webserver_start: null,
    tests: null,
    teardown: null,
  };
  let current = "lock_wait";
  let phaseStart = started;
  let written = false;

  /** @type {import("node:child_process").ChildProcess | undefined} */
  let sampler;
  try {
    sampler = spawn(
      "bash",
      [
        join(toolsDir, "load-sampler.sh"),
        join(runDir, "load.tsv"),
        String(SAMPLE_INTERVAL_S),
        String(process.pid),
      ],
      { detached: true, stdio: "ignore" },
    );
    sampler.on("error", () => {});
    sampler.unref();
  } catch {
    // No sampler is better than no run.
  }

  /**
   * Close the running phase at `now`.
   *
   * @param {number} now - Timestamp
   */
  function closePhase(now) {
    phases[current] = (phases[current] ?? 0) + (now - phaseStart);
  }

  /** Stop the sampler's process group, which also reaps its `sleep`. */
  function stopSampler() {
    const pid = sampler?.pid;
    if (!pid) return;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }

  /**
   * Write run.json once. The first caller wins; errors are swallowed.
   *
   * @param {number} exitCode - The process exit code
   */
  function write(exitCode) {
    if (written) return;
    written = true;
    try {
      const ended = Date.now();
      closePhase(ended);
      if (lock.waited && lock.wait_ms === 0) {
        lock.wait_ms = phases["lock_wait"] ?? 0;
      }
      stopSampler();
      const head = sh("git", ["rev-parse", "HEAD"], cwd);
      const doc = {
        schema: SCHEMA,
        run_id: basename(runDir),
        commit: head,
        commit_short: head ? head.slice(0, 9) : null,
        tree_dirty: treeOfCommit(tree, head),
        branch: sh("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd),
        worktree: sh("git", ["rev-parse", "--show-toplevel"], cwd, cwd),
        kind: options.kind,
        command: options.command,
        filter: options.filter,
        specs: options.specs,
        runner_version: `dop-check ${VERSION}`,
        session_id: process.env["CLAUDE_CODE_SESSION_ID"] ?? null,
        started_at: isoLocal(started),
        ended_at: isoLocal(ended),
        wall_ms: ended - started,
        exit_code: exitCode,
        ...(options.finalize?.(exitCode) ?? {}),
        workers: options.workers,
        lock,
        phases_ms: Object.fromEntries(
          Object.entries(phases).map(([k, v]) => [
            k,
            options.unmeasured?.includes(k) ? null : v,
          ]),
        ),
        host: {
          hostname: hostname(),
          nproc: cpus().length,
          mem_total_mb: memTotalMb(),
          wsl: /microsoft/i.test(proc("/proc/version") ?? ""),
        },
        load: { start: startLoad, end: loadSnapshot() },
        env: options.env ?? null,
      };
      writeFileSync(
        join(runDir, "run.json"),
        `${JSON.stringify(doc, null, 2)}\n`,
      );
    } catch {
      // Metadata must never fail a run.
    }
  }

  process.on("exit", (code) => {
    write(code);
  });

  return {
    phase(name) {
      const now = Date.now();
      if (current === "lock_wait") tree = readTree();
      closePhase(now);
      current = name;
      phaseStart = now;
      if (name !== "lock_wait" && lock.waited && lock.wait_ms === 0) {
        lock.wait_ms = phases["lock_wait"] ?? 0;
      }
    },
    lockWaiting(holder) {
      lock.waited = true;
      if (holder !== undefined) lock.holder = holder;
      else if (options.lockDir && existsSync(options.lockDir)) {
        lock.holder = lockHolder(options.lockDir);
      }
    },
  };
}

/**
 * Total RAM in MB from /proc/meminfo.
 *
 * @returns {number | null} MemTotal in MB
 */
function memTotalMb() {
  const m = /^MemTotal:\s+(\d+)/m.exec(proc("/proc/meminfo") ?? "");
  return m ? Math.floor(Number(m[1]) / 1024) : null;
}

/**
 * A timestamp as ISO 8601 with the local UTC offset, as `date -Iseconds`
 * writes it in load.tsv, plus milliseconds.
 *
 * @param {number} ms - Epoch milliseconds
 * @returns {string} e.g. `2026-10-11T07:29:25.586+02:00`
 */
function isoLocal(ms) {
  const d = new Date(ms);
  const p = (/** @type {number} */ n, w = 2) => String(n).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  const sign = off < 0 ? "-" : "+";
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}` +
    `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
  );
}
