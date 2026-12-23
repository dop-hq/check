import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { ADAPTERS } from "./adapters.mjs";
import { FileFeed, fileEventsFile } from "./file-feed.mjs";
import { forecast } from "./file-forecast.mjs";
import { keepTimes, median } from "./file-times.mjs";
import {
  Tracker,
  cutPast,
  measure,
  roughTime,
  saveHistory,
  tailInto,
} from "./run-progress.mjs";

/**
 * The progress of a run through `dop-burst`: what `run-progress.mjs` counts, printed as the
 * `burst: progress=<json>` line that `dop-burst` takes out of the output and keeps on the live run,
 * here and in the cloud. `dop burst --status` and pult read it there.
 */

/** @typedef {import("./run-progress.mjs").History} History */
/** @typedef {History[string] & { whole?: boolean }} Yardstick `whole`: a run of this label tests the same files each time */

/** The start of a line `dop-burst` reads as progress. */
export const PROGRESS_LINE = "burst: progress=";

/** The run folder's file a remote body leaves its {@link Kept} counts in. */
export const KEPT_FILE = "progress.json";

/** The run folder's file a body here leaves its start in, in ms: until then the run waited. */
export const BODY_AT_FILE = "body-at.txt";

/** How often the counts are read here, in ms. */
export const HERE_TICK_MS = 1000;

/** How often the counts are read on a remote runner, whose log travels every few seconds, in ms. */
export const REMOTE_TICK_MS = 3000;

/** How long a finished command's pipes may stay open under a leftover process, in ms. */
const PIPE_GRACE_MS = 1000;

/** How many running files and how many red tests a line names. */
const NAMED = { running: 5, reds: 12 };

/** How far the end must move, in s, before a line says so though no count changed. */
const MOVED_S = 5;

/** The shares of a run at which its forecast is held against its end afterwards. */
const CHECKED_AT = [25, 50, 75];

/**
 * What a run leaves for the next one: its files' times (`ran`), and a green one its counts and
 * spans as the yardstick.
 *
 * @typedef {{ green: boolean, wallMs: number, snapshot: import("./run-progress.mjs").Snapshot, spans: Record<string, number>, ran: import("./file-times.mjs").Ran | null }} Kept
 */

/**
 * One kind of work of a run, such as `checks`, `unit` or `e2e`.
 *
 * @typedef {object} Lane
 * @property {string} kind - The kind
 * @property {number} done - Units done: tasks started, test files or tests
 * @property {number | null} total - Units in all, null when unknown
 * @property {boolean} exact - Whether the run itself told the total
 * @property {boolean} finished - Whether it is through
 * @property {number} red - Red units
 * @property {number | null} started_at - Epoch in s, null before its first unit
 * @property {number | null} finish_at - Epoch in s: its forecast end, its real one once finished
 * @property {number} [tests] - Tests done, for test files
 * @property {number} [tests_total] - Tests in all, by the files' last runs, for test files
 * @property {{ done: number, total: number, red?: number, file?: string }} [retry] - The run's red files, each run alone, and the one that runs now
 */

/**
 * The history key of a run on a target of `dop-burst`.
 *
 * @param {string} label - The run's label
 * @param {string | null} target - The target, null for a run here
 * @returns {string} The key
 */
export function burstKey(label, target) {
  return target ? `${label}@${target}` : label;
}

/**
 * What a run is measured against: the last green run on the same target, else the last
 * here, cut to the parts it runs.
 *
 * @param {History} history - The stored runs
 * @param {string} label - The run's label
 * @param {string | null} target - The target, null for a run here
 * @param {readonly string[] | null} [own] - The progress parts it runs, null for all
 * @returns {Yardstick | null} The yardstick, null when nothing comparable ran
 */
export function yardstick(history, label, target, own = null) {
  const past = target
    ? (history[burstKey(label, target)] ?? history[label])
    : history[label];
  const cut = own ? cutPast(past, own) : past;
  return cut
    ? { ...cut, ...(/full/.test(label) ? { whole: true } : {}) }
    : null;
}

/**
 * Store what a remote body left in its folder: its files' times, and a green one's counts.
 *
 * @param {NodeJS.ProcessEnv} env - Environment
 * @param {string} key - The history key
 * @param {string} folder - The folder that came home
 * @param {string} runner - The target it ran on
 */
export function keepRemote(env, key, folder, runner) {
  try {
    /** @type {Kept} */
    const kept = JSON.parse(readFileSync(join(folder, KEPT_FILE), "utf8"));
    keepTimes(env, runner, kept.ran);
    if (kept.green)
      saveHistory(env, key, kept.wallMs, kept.snapshot, kept.spans);
  } catch {
    // no counts came home: the next run keeps the older yardstick
  }
}

/** @param {number} ms - A time @returns {number} It in whole seconds */
const inS = (ms) => Math.round(ms / 1000);

/**
 * The lanes of the test files, one per kind. They share the workers, so they share their end.
 *
 * @param {FileFeed} feed - The files' events
 * @param {import("./file-times.mjs").Usual} usual - What is known of them
 * @param {{ finishAt: number | null, retry?: Lane["retry"] | undefined, finished: boolean }} state - The part's
 * @returns {Lane[]} The lanes
 */
function fileLanes(feed, usual, { finishAt, retry, finished }) {
  const kinds = [...new Set(feed.list.map((key) => key.split(":")[0] ?? ""))];
  return kinds.map((kind) => {
    const own = feed.list.filter((key) => key.startsWith(`${kind}:`));
    const ended = own.flatMap((key) => feed.ended.get(key) ?? []);
    const tests = ended.reduce((sum, file) => sum + file.tests, 0);
    const through = ended.length >= own.length;
    const toCome = own
      .filter((key) => !feed.ended.has(key))
      .map((key) => usual.of(key)?.tests ?? null);
    const starts = own.flatMap((key) => {
      const file = feed.ended.get(key);
      return feed.running.get(key) ?? (file ? file.at - (file.ms ?? 0) : []);
    });
    return {
      kind,
      done: ended.length,
      total: own.length,
      exact: true,
      finished: through && (finished || !retry),
      red: ended.filter((file) => file.red > 0).length,
      tests,
      ...(toCome.every((n) => n !== null)
        ? { tests_total: toCome.reduce((sum, n) => sum + (n ?? 0), tests) }
        : {}),
      started_at: starts.length ? inS(Math.min(...starts)) : null,
      finish_at: through
        ? inS(Math.max(...ended.map((file) => file.at)))
        : finishAt,
      ...(retry && ended.some((file) => file.red > 0) ? { retry } : {}),
    };
  });
}

/**
 * Count a command while it runs and print a progress line whenever the counts changed or its end
 * moved.
 *
 * @remarks
 * While test files run, the time left comes from the usual time of each file
 * (`file-forecast.mjs`), and the share done is a share of the time; without the files' events
 * both come from the counts ({@link measure}). A share told once never falls.
 *
 * @param {object} options - The run
 * @param {(line: string) => void} options.write - Takes one whole line with its newline
 * @param {Yardstick | null} [options.past] - What it is measured against
 * @param {import("./file-times.mjs").Usual} [options.usual] - What is known of its test files on this runner
 * @param {string | null} [options.log] - A log to read the output from, for a command that writes there
 * @param {readonly string[]} [options.expect] - The parts it will count. While one of them has neither
 *   started nor a yardstick, the line carries the counts alone: a share of the parts so far would
 *   read as a share of the run.
 * @param {number} [options.tickMs] - Interval
 * @param {() => number} [options.clock] - The clock
 * @returns {{ file: string, feed: (chunk: string) => void, tick: () => void, stop: (code: number) => Kept | null }}
 *   `file` is the counting reporter's (`DOP_CHECK_PROGRESS_FILE`), `feed` takes output, `stop` prints the
 *   last counts and returns what the run leaves
 */
export function startBurstProgress({
  write,
  past = null,
  usual = { of: () => null, speed: null, miss: null },
  log = null,
  expect = [],
  tickMs = HERE_TICK_MS,
  clock = Date.now,
}) {
  const dir = mkdtempSync(join(tmpdir(), "dop-check-progress-"));
  const file = join(dir, "counts.json");
  const tracker = new Tracker(file, clock);
  const files = new FileFeed();
  const tails = [
    tailInto(fileEventsFile(file), files),
    ...(log ? [tailInto(log, tracker)] : []),
  ];
  const started = clock();
  let said = { counts: "", finishAt: /** @type {number | null} */ (null) };
  let shown = 0;
  /** @type {Array<{ at: number, finishAt: number }>} What the forecast said at {@link CHECKED_AT} */
  const checks = [];

  /** @param {import("./run-progress.mjs").Snapshot} snapshot @param {number} now @returns {{ share: number | null, restMs: number | null, pace: number | null, filesRestMs: number | null }} */
  const estimate = (snapshot, now) => {
    const filesPart = partsOf(snapshot, "files")[0]?.part;
    if (filesPart && files.list.length > 0) {
      const f = forecast(files, usual, now);
      const alone =
        filesPart.retry && filesPart.retry.done < filesPart.retry.total;
      /** @type {number | null} */
      let after = 0;
      for (const { counts } of ADAPTERS_OF.tests())
        if (snapshot.parts[counts] || expect.includes(counts)) {
          const rest = restOfTests(counts, snapshot, now);
          after = after === null || rest === null ? null : after + rest;
        }
      const restMs =
        alone || f.restMs === null || after === null ? null : f.restMs + after;
      // From the first thing counted: until then the tools only start up.
      const begun = Math.min(
        files.since ?? now,
        ...Object.values(snapshot.times ?? {}).map((t) => t.start),
      );
      const elapsed = now - begun;
      return {
        share:
          restMs === null
            ? alone || after === null
              ? null
              : f.share
            : elapsed / Math.max(1, elapsed + restMs),
        restMs,
        pace: f.pace,
        filesRestMs: f.restMs,
      };
    }
    // A run by what changed has another scope each time: how many files the last one had says nothing.
    const seen = Object.keys(snapshot.parts);
    const told = Object.keys(past?.parts ?? {}).filter(
      (part) =>
        past?.whole || !ADAPTERS_OF.files().some((a) => a.counts === part),
    );
    if (!expect.every((part) => seen.includes(part) || told.includes(part)))
      return { share: null, restMs: null, pace: null, filesRestMs: null };
    const m = measure(snapshot, past ?? undefined, now - started, {});
    return {
      share: m.fraction,
      restMs: m.restMs,
      pace: null,
      filesRestMs: null,
    };
  };

  /** The time left of a part that counts tests. @param {string} name @param {import("./run-progress.mjs").Snapshot} snapshot @param {number} now @returns {number | null} */
  const restOfTests = (name, snapshot, now) => {
    const part = snapshot.parts[name];
    const before = past?.parts[name];
    if (!part) return before?.ms ?? null;
    if (part.finished) return 0;
    const total = part.total ?? 0;
    const elapsed = now - (snapshot.times?.[name]?.start ?? now);
    if (total > 0 && part.done >= total * 0.1)
      return (elapsed * (total - part.done)) / part.done;
    return before?.ms && before.total
      ? Math.max(0, (before.ms * total) / before.total - elapsed)
      : null;
  };

  /** @param {import("./run-progress.mjs").Snapshot} snapshot @param {number} now @param {ReturnType<typeof estimate>} told @returns {Lane[]} */
  const lanesOf = (snapshot, now, told) => {
    /** @type {(kind: string, name: string, part: import("./run-progress.mjs").Part, restMs: number | null) => Lane} */
    const lane = (kind, name, part, restMs) => {
      const time = snapshot.times?.[name];
      const total = part.total ?? past?.parts[name]?.total ?? null;
      return {
        kind,
        done: part.done,
        total: total === null ? null : Math.max(total, part.done),
        exact: part.exact,
        finished: Boolean(part.finished),
        red: part.red ?? 0,
        started_at: time ? inS(time.start) : null,
        finish_at: part.finished
          ? inS(time?.last ?? now)
          : restMs === null
            ? null
            : inS(now + restMs),
        ...(part.retry ? { retry: part.retry } : {}),
      };
    };
    return Object.values(ADAPTERS).flatMap((adapter) => {
      const { counts: name, unit, lane: kind } = adapter;
      const part = snapshot.parts[name];
      if (unit === "files" && files.list.length > 0)
        return fileLanes(files, usual, {
          finishAt:
            told.filesRestMs === null ? null : inS(now + told.filesRestMs),
          retry: part?.retry,
          finished: Boolean(part?.finished),
        });
      if (!part) return [];
      if (unit === "files")
        return [{ ...lane(kind, name, part, null), tests: part.tests ?? 0 }];
      if (unit === "tests")
        return [lane(kind, name, part, restOfTests(name, snapshot, now))];
      const usualMs = past?.parts[name]?.ms;
      const rest = usualMs
        ? usualMs - (now - (snapshot.times?.[name]?.start ?? now))
        : 0;
      return [lane(kind, name, part, rest > 0 ? rest : null)];
    });
  };

  const redsOf = () =>
    [
      ...files.reds.flatMap(({ key, at, reds }) => {
        const [kind = "", path = ""] = splitKey(key);
        return (reds.length ? reds : [{ name: "", message: "" }]).map(
          (red) => ({
            kind,
            file: path,
            ...red,
            at: inS(at),
          }),
        );
      }),
      ...tracker.reds().map(({ lane, file: path, name, at }) => ({
        kind: lane,
        file: path,
        name,
        at: inS(at),
        message: "",
      })),
    ].slice(-NAMED.reds);

  const tick = () => {
    for (const tail of tails) tail();
    const snapshot = tracker.snapshot();
    if (Object.keys(snapshot.parts).length === 0) return;
    const now = clock();
    const told = estimate(snapshot, now);
    const finishAt = told.restMs === null ? null : inS(now + told.restMs);
    const running = [...files.running];
    const units =
      running.length === 0
        ? tracker
            .running()
            .sort((a, b) => b.active - a.active || b.since - a.since)
            .slice(0, NAMED.running)
        : [];
    const counts = JSON.stringify([
      snapshot.parts,
      running,
      units.map(({ name }) => name),
      files.ended.size,
    ]);
    const moved =
      finishAt === null || said.finishAt === null
        ? finishAt !== said.finishAt
        : Math.abs(finishAt - said.finishAt) >= MOVED_S;
    if (counts === said.counts && !moved) return;
    said = { counts, finishAt };
    const through = Object.values(snapshot.parts).every((p) => p?.finished);
    const percent =
      told.share === null
        ? null
        : Math.max(
            shown,
            Math.min(through ? 100 : 99, Math.round(told.share * 100)),
          );
    if (percent !== null) {
      if (told.restMs !== null && files.list.length > 0)
        for (const mark of CHECKED_AT.slice(checks.length))
          if (percent >= mark && percent < 100)
            checks.push({ at: now, finishAt: now + told.restMs });
      shown = percent;
    }
    const words = measure(snapshot, past ?? undefined, now - started, {
      now,
      parts: snapshot.times ?? {},
    }).shown;
    const line = {
      at: inS(now),
      percent,
      rest_seconds: told.restMs === null ? null : inS(told.restMs),
      finish_at: finishAt,
      spread_seconds:
        told.restMs === null || usual.miss === null
          ? null
          : inS(told.restMs * usual.miss),
      pace: told.pace === null ? null : Math.round(told.pace * 10) / 10,
      parts: snapshot.parts,
      uncounted: expect.filter((part) => !(part in snapshot.parts)),
      lanes: lanesOf(snapshot, now, told),
      running:
        running.length > 0
          ? running
              .sort(([, a], [, b]) => a - b)
              .slice(0, NAMED.running)
              .map(([key, since]) => {
                const [kind, path] = splitKey(key);
                const ms = usual.of(key)?.ms;
                return {
                  kind,
                  file: path,
                  since: inS(since),
                  usual_seconds: ms ? Math.max(1, inS(ms)) : null,
                };
              })
          : units.map(({ lane, name, since }) => ({
              kind: lane,
              file: name,
              since: inS(since),
              usual_seconds: null,
            })),
      reds: redsOf(),
      text: [
        ...words,
        ...(percent === null ? [] : [`~${String(percent)} %`]),
        ...(told.restMs ? [`rest ${roughTime(told.restMs)}`] : []),
      ].join(" · "),
    };
    write(`${PROGRESS_LINE}${JSON.stringify(line)}\n`);
  };

  /** @returns {Kept["ran"]} What the run found out about its files */
  const ranOf = () => {
    const green = [...files.ended].flatMap(([key, { tests, ms, red }]) =>
      red || ms === null
        ? []
        : [/** @type {[string, number, number]} */ ([key, tests, ms])],
    );
    if (green.length === 0) return null;
    const all = files.list.length > 0 && files.ended.size >= files.list.length;
    const end = Math.max(...[...files.ended.values()].map((f) => f.at));
    const wall = end - (files.since ?? end);
    const { work } = forecast(files, usual, end);
    const misses = checks.map(
      ({ at, finishAt }) => Math.abs(finishAt - end) / Math.max(1, end - at),
    );
    return {
      files: green,
      speed:
        all && green.length >= SPEED_FILES && wall > 0 && work > 0
          ? work / wall / files.workers
          : null,
      miss:
        all && partsOf(tracker.snapshot(), "tests").length === 0
          ? median(misses)
          : null,
    };
  };

  const timer = setInterval(tick, tickMs);
  timer.unref();
  return {
    file,
    feed: (chunk) => tracker.feed(chunk),
    tick,
    stop: (code) => {
      clearInterval(timer);
      tick();
      const snapshot = tracker.snapshot();
      rmSync(dir, { recursive: true, force: true });
      if (Object.keys(snapshot.parts).length === 0) return null;
      const spans = Object.fromEntries(
        Object.entries(snapshot.times ?? {}).map(([name, t]) => [
          name,
          t.last - t.start,
        ]),
      );
      return {
        green: code === 0,
        wallMs: clock() - started,
        snapshot,
        spans,
        ran: ranOf(),
      };
    },
  };
}

/** The adapters by what they count. */
const ADAPTERS_OF = {
  files: () => Object.values(ADAPTERS).filter((a) => a.unit === "files"),
  tests: () => Object.values(ADAPTERS).filter((a) => a.unit === "tests"),
};

/**
 * The parts of a snapshot that count one kind of unit.
 *
 * @param {import("./run-progress.mjs").Snapshot} snapshot - What is known
 * @param {keyof typeof ADAPTERS_OF} unit - The unit
 * @returns {{ name: string, part: import("./run-progress.mjs").Part }[]} The parts and their keys
 */
function partsOf(snapshot, unit) {
  return ADAPTERS_OF[unit]().flatMap(({ counts }) => {
    const part = snapshot.parts[counts];
    return part ? [{ name: counts, part }] : [];
  });
}

/** How many files a run needs before its speed says something about the runner. */
const SPEED_FILES = 20;

/** @param {string} key - `<lane>:<path>` @returns {[string, string]} Both */
function splitKey(key) {
  const cut = key.indexOf(":");
  return [key.slice(0, cut), key.slice(cut + 1)];
}

/**
 * Hand on output in whole lines, so a progress line never lands inside one.
 *
 * @param {(text: string) => void} sink - Takes the whole lines
 * @returns {{ feed: (chunk: Buffer) => void, end: () => void }} `end` hands on a last line without newline
 */
function wholeLines(sink) {
  const decoder = new TextDecoder();
  let rest = "";
  return {
    feed: (chunk) => {
      const text = rest + decoder.decode(chunk, { stream: true });
      const cut = text.lastIndexOf("\n") + 1;
      rest = text.slice(cut);
      if (cut > 0) sink(text.slice(0, cut));
    },
    end: () => {
      if (rest) sink(`${rest}\n`);
      rest = "";
    },
  };
}

/**
 * Run a command, hand its output on and count it.
 *
 * @param {string} command - Executable
 * @param {string[]} args - Arguments
 * @param {object} options - The call
 * @param {string} [options.cwd] - Where it runs
 * @param {NodeJS.ProcessEnv} options.env - Its environment
 * @param {(chunk: string) => void} [options.feed] - Counts the output
 * @param {string | null} [options.log] - A file that gets the output as well
 * @returns {Promise<number>} Its exit code
 */
export function runCarried(command, args, { cwd, env, feed, log = null }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      ...(cwd ? { cwd } : {}),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const carry = (/** @type {NodeJS.WriteStream} */ stream) =>
      wholeLines((text) => {
        stream.write(text);
        if (log) appendFileSync(log, text);
        feed?.(text);
      });
    const out = carry(process.stdout);
    const err = carry(process.stderr);
    child.stdout.on("data", out.feed);
    child.stderr.on("data", err.feed);
    const signals = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
    const forward = (/** @type {NodeJS.Signals} */ s) => child.kill(s);
    for (const s of signals) process.on(s, forward);
    let settled = false;
    const settle = (/** @type {number} */ code) => {
      if (settled) return;
      settled = true;
      out.end();
      err.end();
      for (const s of signals) process.off(s, forward);
      resolve(code);
    };
    child.on("error", (error) => {
      process.stderr.write(`${command}: ${error.message}\n`);
      settle(127);
    });
    child.on("exit", (code, signal) => {
      const n = code ?? 128 + (signal ? constants.signals[signal] : 0);
      // A leftover process may hold the pipes open: the output so far is what counts.
      child.on("close", () => settle(n));
      setTimeout(() => settle(n), PIPE_GRACE_MS).unref();
    });
  });
}

/**
 * When the body of a run here began, once it had its workers.
 *
 * @param {string} folder - The run folder
 * @param {number} asked - When the call was made, in ms
 * @returns {number} The start in ms, `asked` when no body began here
 */
export function bodyStart(folder, asked) {
  const file = join(folder, BODY_AT_FILE);
  if (!existsSync(file)) return asked;
  const at = Number(readFileSync(file, "utf8"));
  rmSync(file, { force: true });
  return at || asked;
}
