import { readFileSync, readdirSync } from "node:fs";

/**
 * The watchdog of a command that hangs: no output and no CPU for a while, seen from outside through
 * `/proc`, so nothing in the command has to answer.
 */

/** Exit code of a run the watchdog ended as stalled. */
export const STALLED_EXIT = 77;

/** How often the watchdog samples the run, in ms. */
export const WATCH_INTERVAL_MS = 30_000;

/** No log growth and no CPU for this long means stalled, in ms. */
export const STALL_MS = 3 * 60_000;

/**
 * CPU ticks (1/100 s each) the process tree must use between two samples to count as
 * working: 50 is 0.5 s of CPU per 30 s sample, below what a test that runs uses and
 * above what an idle event loop spends.
 */
const MIN_BUSY_TICKS = 50;

/**
 * Parse one `/proc/<pid>/stat` line.
 *
 * @param {string} text - File content
 * @returns {{ pid: number, ppid: number, ticks: number } | null} Process id,
 *   parent, and utime+stime in clock ticks; null when unreadable
 */
function parseProcStat(text) {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open === -1 || close === -1) return null;
  const pid = Number(text.slice(0, open));
  const f = text.slice(close + 2).split(" ");
  // After the command name field 3 (state) is f[0]; ppid is field 4, utime 14, stime 15.
  const ppid = Number(f[1]);
  const ticks = Number(f[11]) + Number(f[12]);
  return [pid, ppid, ticks].every(Number.isFinite)
    ? { pid, ppid, ticks }
    : null;
}

/**
 * CPU ticks used by a process and all its descendants.
 *
 * @param {{ pid: number, ppid: number, ticks: number }[]} table - Live processes
 * @param {number} root - Tree root
 * @returns {number} Sum of utime+stime over the tree
 */
function treeTicks(table, root) {
  const tree = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table)
      if (tree.has(p.ppid) && !tree.has(p.pid)) {
        tree.add(p.pid);
        grew = true;
      }
  }
  return table.filter((p) => tree.has(p.pid)).reduce((n, p) => n + p.ticks, 0);
}

/**
 * Read every live process from /proc.
 *
 * @returns {{ pid: number, ppid: number, ticks: number }[]} The table
 */
export function readProcTable() {
  const table = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const row = parseProcStat(readFileSync(`/proc/${name}/stat`, "utf8"));
      if (row) table.push(row);
    } catch {
      // The process ended between listing and reading.
    }
  }
  return table;
}

/**
 * One watchdog decision. Activity is a log that grew or tree CPU ticks that
 * rose by at least {@link MIN_BUSY_TICKS} since the last sample; a falling sum
 * (a worker that ended) is not activity.
 *
 * @param {{ at: number, logSize: number, ticks: number } | null} last - The
 *   previous sample with the time of last activity folded in as `at`; null at the start
 * @param {{ now: number, logSize: number, ticks: number }} sample - Now
 * @param {number} [stallMs] - Idle time that counts as stalled
 * @returns {{ state: { at: number, logSize: number, ticks: number }, stalled: boolean }}
 *   The state to pass next time, and whether the run is stalled
 */
export function watchdogStep(last, sample, stallMs = STALL_MS) {
  // A hung run still ticks now and then (its timers, an idle worker), so CPU counts
  // as work only above MIN_BUSY_TICKS since the last sample.
  const active =
    !last ||
    sample.logSize > last.logSize ||
    sample.ticks - last.ticks >= MIN_BUSY_TICKS;
  const at = active
    ? sample.now
    : /** @type {NonNullable<typeof last>} */ (last).at;
  return {
    state: { at, logSize: sample.logSize, ticks: sample.ticks },
    stalled: sample.now - at >= stallMs,
  };
}

/**
 * Watch a run: every {@link WATCH_INTERVAL_MS} compare its log size and its
 * process tree's CPU ticks, and call `onStall` once when {@link watchdogStep}
 * says stalled.
 *
 * @param {object} options - What to watch
 * @param {number} options.pid - Root of the run's process tree
 * @param {() => number} options.logSize - Current size of the run's log
 * @param {() => void} options.onStall - Called once on a stall
 * @param {number} [options.intervalMs] - Sampling interval
 * @param {number} [options.stallMs] - Idle limit
 * @returns {() => void} Stops the watch
 */
export function watchRun({
  pid,
  logSize,
  onStall,
  intervalMs = WATCH_INTERVAL_MS,
  stallMs = STALL_MS,
}) {
  /** @type {ReturnType<typeof watchdogStep>["state"] | null} */
  let state = null;
  const timer = setInterval(() => {
    let size = 0;
    try {
      size = logSize();
    } catch {
      // No log yet counts as no growth.
    }
    const step = watchdogStep(
      state,
      {
        now: Date.now(),
        logSize: size,
        ticks: treeTicks(readProcTable(), pid),
      },
      stallMs,
    );
    state = step.state;
    if (step.stalled) {
      clearInterval(timer);
      onStall();
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
