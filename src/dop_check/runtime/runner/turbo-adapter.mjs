/** Turbo as a run's part: its tasks, counted from its output. */

/**
 * Prefix of a line that states the exact turbo task count before `turbo run`
 * starts; the project's body prints it.
 */
export const TURBO_TOTAL_PREFIX = "turbo-total: ";

/**
 * Counts the tasks of a turbo run. Turbo prints its task count only at the end, and its stream
 * output names no end of a task, so a task counts once it has started.
 *
 * @param {import("./adapters.mjs").CounterTools} tools - The clock and the mark
 * @returns {import("./adapters.mjs").Counter} The counter
 */
function turboCounter({ clock, mark }) {
  /** @type {Set<string>} */
  const started = new Set();
  /** @type {Map<string, { since: number, active: number }>} Tasks not cached, with start and last output */
  const running = new Map();
  /** @type {number | null} */
  let total = null;
  /** @type {number | null} */
  let finished = null;
  let red = 0;
  return {
    line(line, inTests) {
      if (finished !== null || inTests) return false;
      if (line.startsWith(TURBO_TOTAL_PREFIX)) {
        const n = Number(line.slice(TURBO_TOTAL_PREFIX.length).trim());
        if (Number.isInteger(n) && n > 0) {
          total = n;
          mark(String(started.size));
        }
        return true;
      }
      const tasks = /^\s*Tasks:\s+(\d+) successful, (\d+) total/.exec(line);
      if (tasks) {
        finished = Number(tasks[2]);
        red = Math.max(0, finished - Number(tasks[1]));
        running.clear();
        mark("end");
        return true;
      }
      const start = /^(.+?): cache (hit|miss|bypass)\b/.exec(line);
      if (start) {
        const name = start[1] ?? "";
        started.add(name);
        if (start[2] !== "hit") {
          const t = clock();
          running.set(name, { since: t, active: t });
        }
        mark(String(started.size));
        return true;
      }
      const sep = line.indexOf(": ");
      const task = sep > 0 ? running.get(line.slice(0, sep)) : undefined;
      if (task) task.active = clock();
      return false;
    },
    part() {
      if (finished !== null)
        return {
          done: finished,
          total: finished,
          exact: true,
          finished: true,
          red,
        };
      if (started.size === 0 && total === null) return null;
      return {
        done: started.size,
        total,
        exact: total !== null,
        finished: false,
      };
    },
    running: () => [...running].map(([name, times]) => ({ name, ...times })),
  };
}

/** @type {import("./adapters.mjs").Adapter} */
export const turboAdapter = {
  counts: "turbo",
  unit: "tasks",
  lane: "checks",
  counter: turboCounter,
  mixes: false,
  takesWorkers: false,
  records: false,
};
