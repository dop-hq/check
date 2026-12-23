import { playwrightRecord } from "./playwright-record.mjs";

/** Playwright as a run's part: its tests, counted from the lines of its `list` reporter. */

/**
 * Counts the tests of a Playwright run. Its total comes from the line `Running N tests`. Each
 * isolated retry is a Playwright run of its own, which a line of the body announces; its tests are
 * counted apart.
 *
 * @param {import("./adapters.mjs").CounterTools} tools - The clock and the mark
 * @returns {import("./adapters.mjs").Counter} The counter
 */
function playwrightCounter({ clock, mark }) {
  /** @type {number | null} */
  let total = null;
  /** @type {Map<string, boolean>} Test number → its last result was red */
  const done = new Map();
  /** @type {Map<string, { file: string, name: string, at: number }>} The red tests by number */
  const reds = new Map();
  /** @type {{ total: number, runs: number, done: Map<string, boolean> } | null} */
  let retry = null;
  /** The next `Running N tests` line is a retry's. */
  let retryNext = false;
  /** The test lines now are a retry's. */
  let inRetry = false;
  return {
    line(line) {
      if (/^e2e: isolated retry of /.test(line) && total !== null) {
        retry ??= { total: 0, runs: 0, done: new Map() };
        retryNext = true;
        return true;
      }
      const running = /^\s*Running (\d+) tests? using \d+ workers?/.exec(line);
      if (running) {
        if (retryNext && retry) {
          retry.total += Number(running[1]);
          retry.runs += 1;
          retryNext = false;
          inRetry = true;
          mark(`retry ${String(retry.total)}`);
          return true;
        }
        total = Number(running[1]);
        done.clear();
        reds.clear();
        retry = null;
        inRetry = false;
        mark("0");
        return true;
      }
      const ended = /^\s*([✓✘×-])\s+(\d+) \[/.exec(line);
      if (!ended) return false;
      const number = ended[2] ?? "";
      const red = ended[1] === "✘" || ended[1] === "×";
      if (inRetry && retry) {
        retry.done.set(`${String(retry.runs)}:${number}`, red);
        mark(`retry ${String(retry.done.size)}`);
        return true;
      }
      done.set(number, red);
      const said = /\] › (\S+?\.\w+)(?::\d+)* › (.*?)(?: \([\d.]+m?s\))?$/.exec(
        line,
      );
      if (red && said)
        reds.set(number, {
          file: said[1] ?? "",
          name: said[2] ?? "",
          at: clock(),
        });
      else reds.delete(number);
      mark(String(done.size));
      return true;
    },
    part() {
      if (total === null) return null;
      const again = retry && {
        done: retry.done.size,
        total: retry.total,
        red: [...retry.done.values()].filter(Boolean).length,
      };
      return {
        done: done.size,
        total,
        exact: true,
        finished:
          done.size >= total &&
          !retryNext &&
          (!again || again.done >= again.total),
        red: [...done.values()].filter(Boolean).length,
        ...(again ? { retry: again } : {}),
      };
    },
    reds: () => [...reds.values()],
  };
}

/** @type {import("./adapters.mjs").Adapter} */
export const playwrightAdapter = {
  counts: "e2e",
  unit: "tests",
  lane: "e2e",
  counter: playwrightCounter,
  mixes: false,
  takesWorkers: false,
  records: true,
  tests({ stats }) {
    if (typeof stats?.expected !== "number") return null;
    const { expected = 0, unexpected = 0, flaky = 0, skipped = 0 } = stats;
    return {
      passed: expected + flaky,
      total: expected + unexpected + flaky + skipped,
    };
  },
  record: playwrightRecord,
};
