import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { runsDir } from "./runs-dir.mjs";

/**
 * How far a running run is, counted from what the run writes: its output and the progress files of
 * the Vitest reporter. It executes no test.
 *
 * @remarks
 * `burst-progress.mjs` feeds a {@link Tracker} with the body's output and prints what it
 * counted for `dop-burst`. Vitest's totals are exact (the reporter sees the file
 * list before the first file runs, `vitest-progress-reporter.mjs`),
 * Playwright's come from its `Running N tests` line, turbo prints its task
 * count only at the end, so the total is the last comparable run's
 * ({@link loadHistory}) and carries a `~`. A turbo task counts once it has
 * started, since turbo's stream output names no end of a task. The isolated
 * retry of red Vitest files counts into its own file
 * ({@link retryProgressFile}), so the run's count stays on the line. A part
 * that is done shows how long it took, a running one how long it runs, both
 * from when the tracker first saw it.
 */

/**
 * Prefix of a line that states the exact turbo task count before `turbo run`
 * starts; the project's body prints it.
 */
export const TURBO_TOTAL_PREFIX = "turbo-total: ";

/** Weight of a part with no history, in ms: it counts as a minute. */
const DEFAULT_PART_MS = 60_000;

/** File of the last comparable runs' totals and durations, under the runs folder. */
const HISTORY_FILE = "progress-totals.json";

/**
 * Counts of one Vitest run, as the reporter leaves them.
 *
 * @typedef {object} VitestCounts
 * @property {number} done - Files done
 * @property {number} total - Files in all
 * @property {number} [tests] - Tests done
 * @property {number} [red] - Red files
 * @property {number} [redTests] - Red tests
 */

/**
 * One part of a run that counts.
 *
 * @typedef {object} Part
 * @property {number} done - Units done
 * @property {number | null} total - Units in all, null when unknown
 * @property {boolean} exact - The total is stated by the run itself
 * @property {boolean} [finished] - The part has ended
 * @property {number} [red] - Red units (turbo tasks, test files, e2e tests)
 * @property {number} [tests] - Vitest: tests done
 * @property {number} [redTests] - Vitest: red tests
 * @property {VitestCounts} [retry] - The isolated retry of the red files (Vitest) or tests (e2e)
 */

/**
 * When the tracker first saw a part and when its count last changed, in ms.
 *
 * @typedef {{ start: number, last: number }} PartTime
 */

/**
 * What a tracker knows right now.
 *
 * @typedef {object} Snapshot
 * @property {Partial<Record<"turbo" | "vitest" | "e2e", Part>>} parts - The parts seen so far
 * @property {Record<string, PartTime>} [times] - Per part, when it was seen first and changed last
 */

/**
 * The progress file of the isolated retry of a run's red Vitest files, beside
 * the run's own (`vitest.json` → `vitest.retry.json`).
 *
 * @param {string} file - The run's progress file
 * @returns {string} The retry's
 */
export function retryProgressFile(file) {
  return `${file.replace(/\.json$/, "")}.retry.json`;
}

/**
 * @param {string} file - A Vitest progress file
 * @returns {VitestCounts | null} Its counts, null when there is none yet
 */
function readCounts(file) {
  try {
    const counts = JSON.parse(readFileSync(file, "utf8"));
    return Number.isFinite(counts.done) && Number.isFinite(counts.total)
      ? counts
      : null;
  } catch {
    return null; // no file yet: Vitest has not started
  }
}

/** Reads a run's output line by line and counts what finished. */
export class Tracker {
  rest = "";
  /** @type {Set<string>} */
  turboStarted = new Set();
  /** @type {Map<string, { since: number, active: number }>} Non-cached turbo tasks with start and last output time */
  turboRunning = new Map();
  /** @type {number | null} */
  turboTotal = null;
  /** @type {number | null} */
  turboFinished = null;
  turboRed = 0;
  /** @type {number | null} */
  e2eTotal = null;
  /** @type {Map<string, boolean>} e2e test number → its last result was red */
  e2eDone = new Map();
  /** @type {Map<string, { file: string, name: string, at: number }>} The red e2e tests by number */
  e2eReds = new Map();
  /**
   * The runner's isolated retries of red e2e tests,
   * each its own Playwright run, counted apart from the run's tests.
   *
   * @type {{ total: number, runs: number, done: Map<string, boolean> } | null}
   */
  e2eRetry = null;
  /** The next `Running N tests` line is a retry's. */
  e2eRetryNext = false;
  /** The test lines now are a retry's. */
  e2eInRetry = false;
  /** @type {Record<string, PartTime>} */
  times = {};
  /** @type {Record<string, string>} */
  counts = {};
  /** @type {VitestCounts | null} The last counts the reporter's file held */
  vitestRead = null;

  /**
   * @param {string | null} [vitestFile] - The Vitest reporter's progress file
   * @param {() => number} [clock] - The clock the part times are read from
   */
  constructor(vitestFile = null, clock = Date.now) {
    this.vitestFile = vitestFile;
    this.clock = clock;
  }

  /** Forget every count: what is fed next is counted as a run of its own. */
  reset() {
    this.rest = "";
    this.turboStarted = new Set();
    this.turboRunning = new Map();
    this.turboTotal = null;
    this.turboFinished = null;
    this.turboRed = 0;
    this.e2eTotal = null;
    this.e2eDone = new Map();
    this.e2eReds = new Map();
    this.e2eRetry = null;
    this.e2eRetryNext = false;
    this.e2eInRetry = false;
    this.times = {};
    this.counts = {};
    this.vitestRead = null;
  }

  /**
   * Note that a part was seen, and whether its count changed.
   *
   * @param {string} name - The part
   * @param {string} count - Its count as text
   */
  mark(name, count) {
    const t = this.clock();
    const time = this.times[name];
    if (!time) this.times[name] = { start: t, last: t };
    else if (this.counts[name] !== count) time.last = t;
    this.counts[name] = count;
  }

  /**
   * Take a piece of output; a line cut off at its end waits for the rest.
   *
   * @param {string} chunk - Output
   */
  feed(chunk) {
    const lines = (this.rest + stripVTControlCharacters(chunk)).split(/\r?\n/);
    this.rest = lines.pop() ?? "";
    for (const line of lines) this.line(line);
  }

  /** @param {string} line - One plain line */
  line(line) {
    // Once Vitest runs, a turbo line is a test's own output, not the run's.
    const inTests = this.vitestRead !== null;
    if (
      line.startsWith(TURBO_TOTAL_PREFIX) &&
      this.turboFinished === null &&
      !inTests
    ) {
      const n = Number(line.slice(TURBO_TOTAL_PREFIX.length).trim());
      if (Number.isInteger(n) && n > 0) {
        this.turboTotal = n;
        this.mark("turbo", String(this.turboStarted.size));
      }
      return;
    }
    const tasks = /^\s*Tasks:\s+(\d+) successful, (\d+) total/.exec(line);
    if (tasks && this.turboFinished === null && !inTests) {
      this.turboFinished = Number(tasks[2]);
      this.turboRed = Math.max(0, this.turboFinished - Number(tasks[1]));
      this.turboRunning.clear();
      this.mark("turbo", "end");
      return;
    }
    if (this.turboFinished === null && !inTests) {
      const start = /^(.+?): cache (hit|miss|bypass)\b/.exec(line);
      if (start) {
        const name = start[1] ?? "";
        this.turboStarted.add(name);
        if (start[2] !== "hit") {
          const t = this.clock();
          this.turboRunning.set(name, { since: t, active: t });
        }
        this.mark("turbo", String(this.turboStarted.size));
        return;
      }
      if (this.turboRunning.size > 0) {
        const sep = line.indexOf(": ");
        if (sep > 0) {
          const task = this.turboRunning.get(line.slice(0, sep));
          if (task) task.active = this.clock();
        }
      }
    }
    if (/^e2e: isolated retry of /.test(line) && this.e2eTotal !== null) {
      this.e2eRetry ??= { total: 0, runs: 0, done: new Map() };
      this.e2eRetryNext = true;
      return;
    }
    const total = /^\s*Running (\d+) tests? using \d+ workers?/.exec(line);
    if (total) {
      if (this.e2eRetryNext && this.e2eRetry) {
        this.e2eRetry.total += Number(total[1]);
        this.e2eRetry.runs += 1;
        this.e2eRetryNext = false;
        this.e2eInRetry = true;
        this.mark("e2e", `retry ${String(this.e2eRetry.total)}`);
        return;
      }
      this.e2eTotal = Number(total[1]);
      this.e2eDone.clear();
      this.e2eReds.clear();
      this.e2eRetry = null;
      this.e2eInRetry = false;
      this.mark("e2e", "0");
      return;
    }
    const done = /^\s*([✓✘×-])\s+(\d+) \[/.exec(line);
    if (done) {
      const red = done[1] === "✘" || done[1] === "×";
      if (this.e2eInRetry && this.e2eRetry) {
        this.e2eRetry.done.set(
          `${String(this.e2eRetry.runs)}:${done[2] ?? ""}`,
          red,
        );
        this.mark("e2e", `retry ${String(this.e2eRetry.done.size)}`);
        return;
      }
      this.e2eDone.set(done[2] ?? "", red);
      const said = /\] › (\S+?\.\w+)(?::\d+)* › (.*?)(?: \([\d.]+m?s\))?$/.exec(
        line,
      );
      if (red && said)
        this.e2eReds.set(done[2] ?? "", {
          file: said[1] ?? "",
          name: said[2] ?? "",
          at: this.clock(),
        });
      else this.e2eReds.delete(done[2] ?? "");
      this.mark("e2e", String(this.e2eDone.size));
    }
  }

  /**
   * The counts, with the Vitest reporter's files read now.
   *
   * @returns {Snapshot} What is known
   */
  snapshot() {
    /** @type {Snapshot["parts"]} */
    const parts = {};
    if (this.turboFinished !== null)
      parts.turbo = {
        done: this.turboFinished,
        total: this.turboFinished,
        exact: true,
        finished: true,
        red: this.turboRed,
      };
    else if (this.turboStarted.size > 0 || this.turboTotal !== null)
      parts.turbo = {
        done: this.turboStarted.size,
        total: this.turboTotal,
        exact: this.turboTotal !== null,
        finished: false,
      };
    if (this.e2eTotal !== null) {
      const done = this.e2eDone.size;
      const r = this.e2eRetry;
      const retry = r && {
        done: r.done.size,
        total: r.total,
        red: [...r.done.values()].filter(Boolean).length,
      };
      parts.e2e = {
        done,
        total: this.e2eTotal,
        exact: true,
        finished:
          done >= this.e2eTotal &&
          !this.e2eRetryNext &&
          (!retry || retry.done >= retry.total),
        red: [...this.e2eDone.values()].filter(Boolean).length,
        ...(retry ? { retry } : {}),
      };
    }
    const read = this.vitestFile ? readCounts(this.vitestFile) : null;
    // A file that cannot be read for a moment is no run that has not started.
    if (read) this.vitestRead = read;
    const vitest = this.vitestRead;
    if (vitest) {
      const retry = this.vitestFile
        ? readCounts(retryProgressFile(this.vitestFile))
        : null;
      parts.vitest = {
        done: vitest.done,
        total: vitest.total,
        exact: true,
        finished:
          vitest.done >= vitest.total && (!retry || retry.done >= retry.total),
        ...(Number.isFinite(vitest.tests) ? { tests: vitest.tests } : {}),
        ...(Number.isFinite(vitest.red) ? { red: vitest.red } : {}),
        ...(Number.isFinite(vitest.redTests)
          ? { redTests: vitest.redTests }
          : {}),
        ...(retry ? { retry } : {}),
      };
      this.mark(
        "vitest",
        `${String(vitest.done)}/${String(retry?.done ?? "")}`,
      );
    }
    return { parts, times: { ...this.times } };
  }
}

/**
 * Tail a growing file into a tracker.
 *
 * @param {string} file - The log
 * @param {{ feed: (chunk: string) => void }} tracker - Receives what was appended
 * @returns {() => void} Reads what came since the last call
 */
export function tailInto(file, tracker) {
  let offset = 0;
  return () => {
    try {
      const size = statSync(file).size;
      if (size <= offset) return;
      const fd = openSync(file, "r");
      try {
        const buf = Buffer.alloc(size - offset);
        const n = readSync(fd, buf, 0, buf.length, offset);
        offset += n;
        tracker.feed(buf.subarray(0, n).toString("utf8"));
      } finally {
        closeSync(fd);
      }
    } catch {
      // the log is not there yet
    }
  };
}

/**
 * The totals and times of the last comparable run, per run label, and for a remote run the cpus
 * of the runner it ran on.
 *
 * @typedef {Record<string, { wallMs: number, cpus?: number, parts: Record<string, { total: number, ms: number }> }>} History
 */

/**
 * @param {NodeJS.ProcessEnv} env - Environment
 * @returns {History} The stored history, empty when there is none
 */
export function loadHistory(env) {
  try {
    return JSON.parse(readFileSync(join(runsDir(env), HISTORY_FILE), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Remember a finished green run as the next one's yardstick.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string} key - Run label
 * @param {number} wallMs - How long it ran
 * @param {Snapshot} snapshot - Its last counts
 * @param {Record<string, number>} spans - Per part, ms from first to last change
 * @param {{ cpus?: number }} [ran] - What it ran on: the runner's cpus
 */
export function saveHistory(env, key, wallMs, snapshot, spans, ran = {}) {
  /** @type {History[string]["parts"]} */
  const parts = {};
  for (const [name, part] of Object.entries(snapshot.parts))
    if (part && part.done > 0)
      parts[name] = { total: part.total ?? part.done, ms: spans[name] ?? 0 };
  try {
    const history = loadHistory(env);
    history[key] = { wallMs, ...ran, parts };
    mkdirSync(runsDir(env), { recursive: true });
    writeFileSync(join(runsDir(env), HISTORY_FILE), JSON.stringify(history));
  } catch {
    // the yardstick is a convenience
  }
}

/** @param {number} ms - A duration @returns {string} `~45 s` or `~4 min` */
export function roughTime(ms) {
  return ms < 90_000
    ? `~${Math.max(5, Math.round(ms / 5000) * 5)} s`
    : `~${Math.round(ms / 60_000)} min`;
}

/** @param {number} ms - A duration @returns {string} `40 s` or `9 min` */
function took(ms) {
  return ms < 60_000
    ? `${Math.max(0, Math.round(ms / 1000))} s`
    : `${Math.round(ms / 60_000)} min`;
}

/** @param {number} n - Count @param {string} one - Singular @param {string} many - Plural @returns {string} `1 test`, `2 tests` */
function plural(n, one, many) {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/**
 * The counts of one part, without its time: `vitest 1949/1949 dateien, 11816
 * tests, 1 rot (1 test) → retry 1/1 grün`, `e2e 348/348, 4 rot → retry 4/4, 3 rot`.
 *
 * @param {"turbo" | "vitest" | "e2e"} name - The part
 * @param {Part} now - Its counts
 * @param {number | null} total - Its total, its own or the last run's
 * @returns {string} The text
 */
function partText(name, now, total) {
  const count =
    total === null
      ? `${name} ${String(now.done)}`
      : `${name} ${String(now.done)}/${now.exact ? "" : "~"}${String(total)}`;
  if (name === "turbo")
    return `${count} ${now.finished ? "fertig" : "gestartet"}${now.red ? `, ${String(now.red)} rot` : ""}`;
  let text = name === "e2e" ? count : `${count} dateien`;
  if (now.tests !== undefined) text += `, ${String(now.tests)} tests`;
  if (now.red !== undefined) {
    text += `, ${String(now.red)} rot`;
    if (now.red > 0 && now.redTests)
      text += ` (${plural(now.redTests, "test", "tests")})`;
  }
  const retry = now.retry;
  if (retry) {
    const red = retry.red ?? 0;
    const end = retry.done >= retry.total;
    text += ` → retry ${String(retry.done)}/${String(retry.total)}${red > 0 ? `, ${String(red)} rot` : end ? " grün" : ""}`;
  }
  return text;
}

/**
 * The counts and the estimate of one run.
 *
 * @param {Snapshot} snapshot - What is known
 * @param {History[string] | undefined} past - The last comparable run
 * @param {number} elapsedMs - How long it runs
 * @param {{ now?: number, parts?: Record<string, PartTime> }} timing - The clock and the part times
 * @returns {{ shown: string[], fraction: number | null, restMs: number | null }} The parts' texts, the
 *   share done (null without a total) and the time left (null when nothing tells it)
 */
export function measure(snapshot, past, elapsedMs, timing) {
  const names = /** @type {const} */ (["turbo", "vitest", "e2e"]);
  /** @type {string[]} */
  const shown = [];
  let weight = 0;
  let share = 0;
  for (const name of names) {
    const now = snapshot.parts[name];
    const before = past?.parts[name];
    if (!now && !before) continue;
    const total = now?.total ?? before?.total ?? null;
    const done = now?.done ?? 0;
    if (now) {
      const time = timing.parts?.[name];
      const clock = timing.now ?? Date.now();
      const when = !time
        ? ""
        : now.finished
          ? ` (${took(time.last - time.start)})`
          : `, seit ${took(clock - time.start)}`;
      shown.push(`${partText(name, now, total)}${when}`);
    }
    if (total) {
      // The yardstick's time scales with the count: 133 files that took 2 min say little about 2092.
      const scale =
        before?.ms && before.total && total ? total / before.total : 1;
      const w = (before?.ms || DEFAULT_PART_MS) * scale;
      weight += w;
      share += w * Math.min(1, done / total);
    }
  }
  if (weight === 0) return { shown, fraction: null, restMs: null };
  const f = share / weight;
  const restMs =
    f >= 1
      ? 0
      : f >= 0.1
        ? (elapsedMs * (1 - f)) / f
        : past?.wallMs
          ? Math.max(0, past.wallMs - elapsedMs)
          : null;
  return { shown, fraction: f, restMs };
}

/**
 * A yardstick cut to the parts one source runs; a cut one's wall time is its parts' times, since
 * the whole run's wall covers parts the source does not run.
 *
 * @param {History[string] | undefined} past - The stored run
 * @param {readonly string[]} own - The parts the source runs
 * @returns {History[string] | undefined} The run with only those parts
 */
export function cutPast(past, own) {
  if (!past) return undefined;
  const all = Object.entries(past.parts);
  const kept = all.filter(([name]) => own.includes(name));
  if (kept.length === all.length) return past;
  return {
    ...past,
    wallMs: kept.reduce((sum, [, part]) => sum + part.ms, 0),
    parts: Object.fromEntries(kept),
  };
}
