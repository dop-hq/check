// A Vitest reporter that counts finished test files for the progress line of a
// running run (`run-progress.mjs`, `burst-progress.mjs`).
//
// `vitest.config.mts` and the related run add it when `DOP_CHECK_PROGRESS_FILE`
// names a file; a `--reporter` on the command line replaces the config's
// reporters, so the caller then appends it by path and it reads the file
// name from the environment. The file gets `{ done, total, tests, red,
// redTests }`: the test files of the run, known from its file list before any
// of them runs, those that ended, the tests that ended, and the red files and
// tests among them.
//
// Beside it, `<name>.files.jsonl` gets one line per event (`file-feed.mjs`
// reads them): the run's file list, and each file's start and end with its wall
// time, its tests and its reds.
//
// It takes `DOP_CHECK_PROGRESS_FILE` out of the environment, so a Vitest that a test
// starts in a worker never counts into the file of the run around it.

import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { LANES_ENV, fileEventsFile } from "./file-feed.mjs";

/** How many red tests of one file are named. */
const REDS_NAMED = 5;

/** @returns {Record<string, string>} The lanes the run's plan names, none when it names none */
function lanesInForce() {
  try {
    return JSON.parse(process.env[LANES_ENV] ?? "{}");
  } catch {
    return {};
  }
}

export default class ProgressReporter {
  /**
   * @param {{ file?: string, lanes?: Record<string, string> }} [options] - Where the counts go, default
   *   `DOP_CHECK_PROGRESS_FILE`, and the lane of each project that has one of its own, default `DOP_CHECK_PROGRESS_LANES`
   */
  constructor({ file, lanes = lanesInForce() } = {}) {
    this.lanes = lanes;
    this.file = file ?? process.env.DOP_CHECK_PROGRESS_FILE ?? "";
    if (process.env.DOP_CHECK_PROGRESS_FILE === this.file)
      delete process.env.DOP_CHECK_PROGRESS_FILE;
    this.done = 0;
    this.total = 0;
    this.tests = 0;
    this.red = 0;
    this.redTests = 0;
    this.last = 0;
    /** @type {Map<string, number>} */
    this.started = new Map();
  }

  /** @param {{ config?: { maxWorkers?: unknown } }} vitest - The run, its config resolved */
  onInit(vitest) {
    this.workers = Number(vitest?.config?.maxWorkers) || null;
  }

  /**
   * A file's key: the lane of its project, `unit` for one without a lane of its own, and its path.
   * Vitest adds the browser to a browser project's name (`ui (chromium)`).
   *
   * @param {string | undefined} project - The file's project
   * @param {string} path - Its absolute path
   * @returns {string} The key
   */
  keyOf(project = "", path) {
    const [, lane = "unit"] =
      Object.entries(this.lanes).find(
        ([name]) => project === name || project.startsWith(`${name} (`),
      ) ?? [];
    return `${lane}:${relative(process.cwd(), path).split(sep).join("/")}`;
  }

  /** @param {boolean} force - Write even when the last write is a moment ago */
  write(force) {
    const now = Date.now();
    if (!this.file || (!force && now - this.last < 1000)) return;
    this.last = now;
    try {
      // Renamed into place: a reader in the middle of a plain write finds an empty file.
      const tmp = `${this.file}.${String(process.pid)}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify({
          done: this.done,
          total: this.total,
          tests: this.tests,
          red: this.red,
          redTests: this.redTests,
        }),
      );
      renameSync(tmp, this.file);
    } catch {
      // the progress line is a convenience
    }
  }

  /** @param {Record<string, unknown>} event - What happened */
  event(event) {
    if (!this.file) return;
    try {
      appendFileSync(
        fileEventsFile(this.file),
        `${JSON.stringify({ at: Date.now(), ...event })}\n`,
      );
    } catch {
      // the forecast is a convenience
    }
  }

  /** @param {ReadonlyArray<import("vitest/node").TestSpecification>} specifications - The run's files */
  onTestRunStart(specifications) {
    this.done = 0;
    this.total = specifications.length;
    this.tests = 0;
    this.red = 0;
    this.redTests = 0;
    this.started.clear();
    this.event({
      ...(this.workers ? { workers: this.workers } : {}),
      list: specifications
        .filter((s) => s?.moduleId)
        .map((s) => this.keyOf(s.project?.name, s.moduleId)),
    });
    this.write(true);
  }

  /** @param {import("vitest/node").TestModule} testModule - A file about to start */
  onTestModuleQueued(testModule) {
    const key = this.keyOf(testModule.project?.name, testModule.moduleId);
    this.started.set(key, Date.now());
    this.event({ start: key });
  }

  /** @param {import("vitest/node").TestCase} testCase - A test that ended */
  onTestCaseResult(testCase) {
    this.tests += 1;
    if (testCase?.result?.()?.state === "failed") this.redTests += 1;
  }

  /** @param {import("vitest/node").TestModule} testModule - A file that ended */
  onTestModuleEnd(testModule) {
    this.done += 1;
    const red = testModule?.state?.() === "failed";
    if (red) this.red += 1;
    if (testModule?.moduleId) this.ended(testModule, red);
    this.write(this.done >= this.total);
  }

  /** @param {import("vitest/node").TestModule} testModule - A file that ended @param {boolean} red - It failed */
  ended(testModule, red) {
    const key = this.keyOf(testModule.project?.name, testModule.moduleId);
    const cases = [...(testModule.children?.allTests?.() ?? [])];
    const failed = cases.filter((c) => c.result()?.state === "failed");
    const start = this.started.get(key);
    this.event({
      end: key,
      tests: cases.length,
      ...(start === undefined ? {} : { ms: Date.now() - start }),
      ...(red
        ? {
            red: Math.max(1, failed.length),
            reds: failed.slice(0, REDS_NAMED).map((c) => ({
              name: c.fullName,
              message: firstLine(c.result()?.errors?.[0]?.message),
            })),
          }
        : {}),
    });
  }

  onTestRunEnd() {
    this.write(true);
  }
}

/** @param {string | undefined} text - An error's message @returns {string} Its first line, cut */
function firstLine(text) {
  return (text ?? "")
    .trim()
    .replace(/\n[^]*$/, "")
    .slice(0, 160);
}
