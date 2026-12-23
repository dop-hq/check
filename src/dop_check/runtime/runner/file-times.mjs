import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { readJsonObject, writeWhole } from "./json-file.mjs";
import { runsDir } from "./runs-dir.mjs";

/**
 * How long each test file took on each runner, and how many tests it held: the memory the forecast
 * of a run (`file-forecast.mjs`) reads. One file under the runs folder, per runner (`here` or
 * the target of `dop-burst`) its files' last times, how much work it did per worker and second of wall time,
 * and how far its forecasts missed.
 */

/** The memory's file, under the runs folder. */
const TIMES_FILE = "file-times.json";

/** The runner's name of a run on this machine. */
export const HERE = "here";

/** The environment variable that carries the memory to a remote runner ({@link packTimes}). */
export const TIMES_ENV = "DOP_CHECK_FILE_TIMES";

/** How many times of a file are kept; the forecast takes their median. */
const KEEP = 5;

/** How many runs' speeds and misses are kept. */
const KEEP_RUNS = 10;

/** How long the packed memory may get; a remote runner gets the slowest files, which decide. */
const PACKED_MAX = 32_000;

/**
 * One runner's memory. A file's entry is its test count and its last times in ms.
 *
 * @typedef {{ files: Record<string, number[]>, speeds: number[], misses: number[] }} RunnerTimes
 */

/**
 * What a run found out about its files.
 *
 * @typedef {{ files: Array<[key: string, tests: number, ms: number]>, speed: number | null, miss: number | null }} Ran
 */

/**
 * What the forecast asks: a file's usual time and tests, the runner's usual speed and miss.
 *
 * @typedef {object} Usual
 * @property {(key: string) => { ms: number, tests: number } | null} of - A file, null for an unknown one
 * @property {number | null} speed - Work per worker and wall time, null while no run on this runner told it
 * @property {number | null} miss - The usual miss of a forecast as a share of the rest, null below three runs
 */

/**
 * @param {readonly number[]} values - Numbers
 * @returns {number | null} The middle one, null for none
 */
export function median(values) {
  return [...values].sort((a, b) => a - b)[values.length >> 1] ?? null;
}

/** @param {NodeJS.ProcessEnv} env - Environment @returns {Record<string, RunnerTimes>} Per runner */
function load(env) {
  return /** @type {Record<string, RunnerTimes>} */ (
    readJsonObject(join(runsDir(env), TIMES_FILE)) ?? {}
  );
}

/** @param {number[]} speeds @param {number[]} misses @returns {{ speed: number | null, miss: number | null }} */
const runnerWords = (speeds, misses) => ({
  speed: median(speeds),
  miss: misses.length >= 3 ? median(misses) : null,
});

/**
 * The files as `[key, tests, ms]`: the runner's own times, another runner's for a file it never ran.
 *
 * @param {Record<string, RunnerTimes>} all - The memory
 * @param {string} runner - The runner
 * @returns {Map<string, { ms: number, tests: number }>} Per file its usual
 */
function filesOf(all, runner) {
  const usual = new Map();
  const others = Object.keys(all).filter((name) => name !== runner);
  for (const name of [...others, runner])
    for (const [key, [tests = 0, ...times]] of Object.entries(
      all[name]?.files ?? {},
    )) {
      const ms = median(times);
      if (ms !== null) usual.set(key, { ms, tests });
    }
  return usual;
}

/**
 * What the forecast of a run on a runner asks.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string} runner - {@link HERE} or a target
 * @returns {Usual} The usual
 */
export function usualOn(env, runner) {
  const all = load(env);
  const files = filesOf(all, runner);
  return {
    of: (key) => files.get(key) ?? null,
    ...runnerWords(all[runner]?.speeds ?? [], all[runner]?.misses ?? []),
  };
}

/**
 * Remember what a run found out.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string} runner - {@link HERE} or a target
 * @param {Ran | null | undefined} ran - Its findings
 */
export function keepTimes(env, runner, ran) {
  if (!ran?.files.length) return;
  try {
    const all = load(env);
    const own = (all[runner] ??= { files: {}, speeds: [], misses: [] });
    for (const [key, tests, ms] of ran.files)
      own.files[key] = [
        tests,
        ...(own.files[key] ?? []).slice(1).slice(1 - KEEP),
        Math.round(ms),
      ];
    if (ran.speed !== null)
      own.speeds = [...own.speeds, ran.speed].slice(-KEEP_RUNS);
    if (ran.miss !== null)
      own.misses = [...own.misses, ran.miss].slice(-KEEP_RUNS);
    writeWhole(join(runsDir(env), TIMES_FILE), all);
  } catch {
    // the memory is a convenience
  }
}

/** @param {string} key - A file's key @returns {string} A short name for it (FNV-1a) */
function short(key) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++)
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(36);
}

/**
 * The usual of a runner as text for its environment, the slowest files first and cut at a size a
 * command line carries.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string} runner - The target
 * @returns {string} The text {@link unpackTimes} reads
 */
export function packTimes(env, runner) {
  const all = load(env);
  const lines = [...filesOf(all, runner)]
    .sort(([, a], [, b]) => b.ms - a.ms)
    .map(
      ([key, { ms, tests }]) =>
        `${short(key)} ${String(Math.round(ms / 100))} ${String(tests)}`,
    );
  const head = JSON.stringify({
    speeds: all[runner]?.speeds ?? [],
    misses: all[runner]?.misses ?? [],
  });
  for (;;) {
    const text = deflateRawSync([head, ...lines].join("\n")).toString("base64");
    if (text.length <= PACKED_MAX || lines.length === 0) return text;
    lines.length = Math.floor(lines.length * 0.85);
  }
}

/**
 * @param {string | undefined} text - What {@link packTimes} made
 * @returns {Usual} The usual, one that knows nothing for no or unreadable text
 */
export function unpackTimes(text) {
  const files = new Map();
  let head = { speeds: [], misses: [] };
  try {
    const [first = "", ...lines] = inflateRawSync(
      Buffer.from(text ?? "", "base64"),
    )
      .toString()
      .split("\n");
    head = JSON.parse(first);
    for (const line of lines) {
      const [name, tenths, tests] = line.split(" ");
      files.set(name, { ms: Number(tenths) * 100, tests: Number(tests) });
    }
  } catch {
    // no memory came along
  }
  return {
    of: (key) => files.get(short(key)) ?? null,
    ...runnerWords(head.speeds, head.misses),
  };
}
