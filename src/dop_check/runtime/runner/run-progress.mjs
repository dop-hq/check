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
import { ADAPTERS } from "./adapters.mjs";
import { runsDir } from "./runs-dir.mjs";

/**
 * How far a running run is, counted from what the run writes: its output and the progress file of a
 * framework's reporter. It executes no test.
 *
 * @remarks
 * `burst-progress.mjs` feeds a {@link Tracker} with the body's output and prints what it
 * counted for `dop-burst`. Each adapter brings the counter of its part (`adapters.mjs`). A total the
 * run does not tell is the last comparable run's
 * ({@link loadHistory}) and carries a `~`. A part
 * that is done shows how long it took, a running one how long it runs, both
 * from when the tracker first saw it.
 */

/** Weight of a part with no history, in ms: it counts as a minute. */
const DEFAULT_PART_MS = 60_000;

/** File of the last comparable runs' totals and durations, under the runs folder. */
const HISTORY_FILE = "progress-totals.json";

/**
 * One part of a run that counts.
 *
 * @typedef {object} Part
 * @property {number} done - Units done
 * @property {number | null} total - Units in all, null when unknown
 * @property {boolean} exact - The total is stated by the run itself
 * @property {boolean} [finished] - The part has ended
 * @property {number} [red] - Red units
 * @property {number} [tests] - Tests done, where the units are files
 * @property {number} [redTests] - Red tests, where the units are files
 * @property {{ done: number, total: number, red?: number, file?: string }} [retry] - The isolated retry of its reds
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
 * @property {Record<string, Part>} parts - The parts seen so far, by the key their adapter counts under
 * @property {Record<string, PartTime>} [times] - Per part, when it was seen first and changed last
 */

/** Reads a run's output line by line and counts what finished. */
export class Tracker {
  rest = "";
  /** @type {Record<string, PartTime>} */
  times = {};
  /** @type {Record<string, string>} */
  counts = {};

  /**
   * @param {string | null} [file] - The progress file a framework's reporter writes
   * @param {() => number} [clock] - The clock the part times are read from
   */
  constructor(file = null, clock = Date.now) {
    this.clock = clock;
    this.counters = Object.values(ADAPTERS).map((adapter) => ({
      adapter,
      counter: adapter.counter({
        file,
        clock,
        mark: (count) => this.mark(adapter.counts, count),
      }),
    }));
    /** Whether a reporter has counted: from then on a line can be a test's own output. */
    this.inTests = false;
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
    for (const line of lines)
      this.counters.some(({ counter }) => counter.line?.(line, this.inTests));
  }

  /**
   * The counts, with a reporter's progress file read now.
   *
   * @returns {Snapshot} What is known
   */
  snapshot() {
    /** @type {Snapshot["parts"]} */
    const parts = {};
    for (const { adapter, counter } of this.counters) {
      const part = counter.part();
      if (!part) continue;
      parts[adapter.counts] = part;
      if (adapter.unit === "files") this.inTests = true;
    }
    return { parts, times: { ...this.times } };
  }

  /**
   * The units that run now, for the parts whose output names them.
   *
   * @returns {{ lane: string, name: string, since: number, active: number }[]} One entry each
   */
  running() {
    return this.counters.flatMap(({ adapter, counter }) =>
      (counter.running?.() ?? []).map((unit) => ({
        lane: adapter.lane,
        ...unit,
      })),
    );
  }

  /**
   * The red tests the output named.
   *
   * @returns {{ lane: string, file: string, name: string, at: number }[]} One entry each
   */
  reds() {
    return this.counters.flatMap(({ adapter, counter }) =>
      (counter.reds?.() ?? []).map((red) => ({ lane: adapter.lane, ...red })),
    );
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
 * @param {import("./adapters.mjs").Adapter} adapter - What counted it
 * @param {Part} now - Its counts
 * @param {number | null} total - Its total, its own or the last run's
 * @returns {string} The text
 */
function partText({ counts: name, unit }, now, total) {
  const count =
    total === null
      ? `${name} ${String(now.done)}`
      : `${name} ${String(now.done)}/${now.exact ? "" : "~"}${String(total)}`;
  if (unit === "tasks")
    return `${count} ${now.finished ? "fertig" : "gestartet"}${now.red ? `, ${String(now.red)} rot` : ""}`;
  let text = unit === "files" ? `${count} dateien` : count;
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
  /** @type {string[]} */
  const shown = [];
  let weight = 0;
  let share = 0;
  for (const adapter of Object.values(ADAPTERS)) {
    const name = adapter.counts;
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
      shown.push(`${partText(adapter, now, total)}${when}`);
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
