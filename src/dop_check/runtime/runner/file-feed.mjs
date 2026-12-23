/**
 * What the Vitest progress reporter (`vitest-progress-reporter.mjs`) says per test file while
 * a run is on: the file list, each start, each end.
 */

/** The lanes a run's plan names, as JSON: the lane of each Vitest project that has one of its own. */
export const LANES_ENV = "DOP_CHECK_PROGRESS_LANES";

/**
 * A red test file.
 *
 * @typedef {object} RedFile
 * @property {string} key - `<lane>:<repo-relative path>`
 * @property {number} at - When it ended, in ms
 * @property {number} tests - Its red tests
 * @property {Array<{ name: string, message: string }>} reds - The first of them
 */

/**
 * The file beside a progress file that takes one JSON line per event.
 *
 * @param {string} file - The run's progress file (`vitest.json`)
 * @returns {string} `vitest.files.jsonl`
 */
export function fileEventsFile(file) {
  return `${file.replace(/\.json$/, "")}.files.jsonl`;
}

/** Collects the events of one Vitest run; a new file list starts over. */
export class FileFeed {
  rest = "";
  /** @type {string[]} */
  list = [];
  workers = 1;
  /** @type {Map<string, number>} Running file → its start in ms */
  running = new Map();
  /** @type {Map<string, { at: number, tests: number, ms: number | null, red: number }>} */
  ended = new Map();
  /** @type {RedFile[]} */
  reds = [];
  /** @type {number | null} When the first file started, in ms */
  since = null;

  /** @param {string[]} list - The run's files @param {number} [workers] - How many run at once at most */
  reset(list, workers = 1) {
    this.list = list;
    this.workers = workers;
    this.running = new Map();
    this.ended = new Map();
    this.reds = [];
    this.since = null;
  }

  /**
   * Take a piece of the event file; a line cut off at its end waits for the rest.
   *
   * @param {string} chunk - New text
   */
  feed(chunk) {
    const lines = (this.rest + chunk).split("\n");
    this.rest = lines.pop() ?? "";
    for (const line of lines) {
      try {
        this.take(JSON.parse(line));
      } catch {
        // a line of something else
      }
    }
  }

  /** @param {Record<string, any>} event - One event */
  take(event) {
    if (Array.isArray(event["list"]))
      this.reset(event["list"], event["workers"]);
    else if (event["start"]) {
      this.running.set(event["start"], event["at"]);
      this.since ??= event["at"];
    } else if (event["end"]) {
      const key = String(event["end"]);
      this.running.delete(key);
      this.ended.set(key, {
        at: event["at"],
        tests: event["tests"] ?? 0,
        ms: event["ms"] ?? null,
        red: event["red"] ?? 0,
      });
      if (event["red"])
        this.reds.push({
          key,
          at: event["at"],
          tests: event["red"],
          reds: event["reds"] ?? [],
        });
    }
  }
}
