import { median } from "./file-times.mjs";

/**
 * When a running Vitest run is through, from the usual time of each of its files
 * (`file-times.mjs`) and the speed it runs at.
 *
 * @remarks
 * Counting files misses by a factor of two and more, since the slowest file takes a hundred times
 * the fastest: the unit here is a file's usual time on the runner. What is done of it per second of
 * wall time is the run's speed, which carries the workers and the machine's load; at the start the
 * runner's usual speed stands in for it. The run is never through before its longest file is.
 */

/** From which share of files with a known time a rest is told. */
const KNOWN_SHARE = 0.5;

/** How much the usual speed weighs beside the measured one, as a share of the run's work. */
const PRIOR_WEIGHT = 0.1;

/** A running file never counts as done, however long it already takes. */
const RUNNING_MOST = 0.95;

/** How long a run must be on before its own speed is compared with the usual, in ms. */
const PACE_AFTER_MS = 20_000;

/**
 * @typedef {object} Forecast
 * @property {number | null} restMs - The time left, null while too few files are known
 * @property {number} share - The share of the work done
 * @property {number} work - The usual times of every file together, in ms
 * @property {number | null} pace - Times slower than usual on this runner (1.4), null when nothing tells it
 */

/**
 * @param {Pick<import("./file-feed.mjs").FileFeed, "list" | "running" | "ended" | "since"> & { workers?: number }} feed - The files' events
 * @param {import("./file-times.mjs").Usual} usual - What is known of them
 * @param {number} now - The clock
 * @returns {Forecast} The forecast
 */
export function forecast(
  { list, running, ended, since, workers = 1 },
  usual,
  now,
) {
  const known = list.flatMap((key) => usual.of(key)?.ms ?? []);
  if (list.length === 0 || known.length < list.length * KNOWN_SHARE)
    return {
      restMs: list.length > 0 && ended.size >= list.length ? 0 : null,
      share: list.length > 0 ? Math.min(1, ended.size / list.length) : 0,
      work: 0,
      pace: null,
    };
  const middle = median(known) ?? 0;
  let work = 0;
  let done = 0;
  let longest = 0;
  for (const key of list) {
    const ms = Math.max(1, usual.of(key)?.ms ?? middle);
    const start = running.get(key);
    const own = ended.has(key)
      ? ms
      : start === undefined
        ? 0
        : Math.min(ms * RUNNING_MOST, Math.max(0, now - start));
    work += ms;
    done += own;
    longest = Math.max(longest, ms - own);
  }
  const elapsed = since === null ? 0 : Math.max(0, now - since);
  const prior = usual.speed && usual.speed * workers;
  const lead = prior ? (PRIOR_WEIGHT * work) / prior : 0;
  const speed =
    elapsed + lead > 0 ? (done + lead * (prior ?? 0)) / (elapsed + lead) : 0;
  return {
    restMs:
      done >= work
        ? 0
        : speed > 0
          ? Math.max((work - done) / speed, longest)
          : null,
    share: done / work,
    work,
    pace:
      prior && done > 0 && elapsed >= PACE_AFTER_MS
        ? prior / (done / elapsed)
        : null,
  };
}
