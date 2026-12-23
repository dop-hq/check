import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Tracker,
  measure,
} from "../../src/dop_check/runtime/runner/run-progress.mjs";
import {
  FileFeed,
  LANES_ENV,
  fileEventsFile,
} from "../../src/dop_check/runtime/runner/file-feed.mjs";
import { retryProgressFile } from "../../src/dop_check/runtime/runner/reporter-counter.mjs";
import ProgressReporter from "../../src/dop_check/runtime/runner/vitest-progress-reporter.mjs";

/** The hooks a test calls, with as much of Vitest's own objects as the reporter reads. */
type Hooks = Record<
  | "onInit"
  | "onTestRunStart"
  | "onTestModuleQueued"
  | "onTestCaseResult"
  | "onTestModuleEnd"
  | "onTestRunEnd",
  (value?: unknown) => void
>;
const reporterTo = (
  options: ConstructorParameters<typeof ProgressReporter>[0],
) => new ProgressReporter(options) as unknown as Hooks;

/** The texts of the parts a tracker counted, without a yardstick. */
const shown = (tracker: Tracker): string[] =>
  measure(tracker.snapshot(), undefined, 60_000, {}).shown;

describe("the progress of a running run", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "run-progress-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("counts turbo tasks, e2e tests and Vitest files into one text each, with the share done and the time left", () => {
    const file = join(dir, "vitest.json");
    const tracker = new Tracker(file);
    tracker.feed(
      "web:lint: cache miss, executing a1\n//:check:covers: cache hit, replaying logs b2\n\u001b[32mRunning 40 tests using 4 workers\u001b[0m\n  ✓  1 [chromium] › e2e/a.spec.ts:1:1 › x (1s)\n  ✘  2 [chromium] › e2e/a.spec.ts:2:1 › y (1s)\n  ✘  2 [chromium] › e2e/a.spec.ts:2:1 › y (retry #1) (1s)\n  ✓  3 [chro",
    );
    writeFileSync(file, JSON.stringify({ done: 184, total: 412 }));
    const snap = tracker.snapshot();
    expect(snap.parts.turbo).toEqual({
      done: 2,
      total: null,
      exact: false,
      finished: false,
    });
    expect(snap.parts.e2e).toEqual({
      done: 2,
      total: 40,
      exact: true,
      finished: false,
      red: 1,
    });
    const past = {
      wallMs: 600_000,
      parts: {
        turbo: { total: 33, ms: 60_000 },
        vitest: { total: 400, ms: 300_000 },
      },
    };
    const counted = measure(snap, past, 120_000, {});
    expect(counted.shown).toEqual([
      "turbo 2/~33 gestartet",
      "vitest 184/412 dateien",
      "e2e 2/40, 1 rot",
    ]);
    // turbo weighs its minute, Vitest its 5 scaled by 412 files over 400, e2e one minute
    expect(counted.fraction).toBeCloseTo(
      (60 * (2 / 33) + 309 * (184 / 412) + 60 * (2 / 40)) / (60 + 309 + 60),
    );
    expect(counted.restMs).toBeCloseTo(
      (120_000 * (1 - Number(counted.fraction))) / Number(counted.fraction),
    );
    expect(measure({ parts: {} }, undefined, 0, {})).toEqual({
      shown: [],
      fraction: null,
      restMs: null,
    });
  });

  it("lets the Vitest reporter state the file total before the first file ends", () => {
    const file = join(dir, "v.json");
    const reporter = reporterTo({ file });
    reporter.onTestRunStart([{}, {}, {}]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      done: 0,
      total: 3,
    });
    reporter.onTestModuleEnd();
    reporter.onTestRunEnd();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      done: 1,
      total: 3,
      tests: 0,
      red: 0,
      redTests: 0,
    });
  });

  it("keeps the last counts while the reporter's file cannot be read", () => {
    const file = join(dir, "torn.json");
    writeFileSync(file, JSON.stringify({ done: 13, total: 130, tests: 90 }));
    const tracker = new Tracker(file);
    tracker.feed(
      "• Running check in 1 packages\n Tasks:    1 successful, 1 total\n",
    );
    expect(tracker.snapshot().parts.vitest).toMatchObject({ done: 13 });
    writeFileSync(file, "");
    expect(tracker.snapshot().parts.vitest).toMatchObject({
      done: 13,
      total: 130,
    });
  });

  it("takes a turbo summary a test prints for the test's, not for the run's checks", () => {
    const file = join(dir, "nested.json");
    writeFileSync(file, JSON.stringify({ done: 13, total: 130, tests: 90 }));
    const tracker = new Tracker(file);
    tracker.snapshot();
    tracker.feed("a:lint: cache hit, x\n Tasks:    2 successful, 2 total\n");
    expect(Object.keys(tracker.snapshot().parts)).toEqual(["vitest"]);
  });

  it("counts into its own run only: a Vitest inside a test inherits no file", () => {
    const file = join(dir, "own.json");
    vi.stubEnv("DOP_CHECK_PROGRESS_FILE", file);
    const reporter = new ProgressReporter();
    expect(reporter.file).toBe(file);
    expect(process.env["DOP_CHECK_PROGRESS_FILE"]).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("lets the Vitest reporter say each file's start, end, tests and reds", () => {
    const file = join(dir, "events.json");
    const lanes = { infra: "infra", "ui-browser": "browser" };
    vi.stubEnv(LANES_ENV, JSON.stringify(lanes));
    const reporter = reporterTo({ file });
    vi.unstubAllEnvs();
    const module = (path: string, project: string, state: string) => ({
      moduleId: join(process.cwd(), path),
      project: { name: project },
      state: () => state,
      children: {
        allTests: () => [
          { fullName: "s > fine", result: () => ({ state: "passed" }) },
          ...(state === "failed"
            ? [
                {
                  fullName: "s > broken",
                  result: () => ({
                    state: "failed",
                    errors: [{ message: "expected 1\nmore" }],
                  }),
                },
              ]
            : []),
        ],
      },
    });
    const red = module("tools/tests/a.test.ts", "infra", "failed");
    const green = module("packages/core/b.test.ts", "core", "passed");
    const browser = module(
      "packages/ui/c.browser.test.tsx",
      "ui-browser (chromium)",
      "passed",
    );
    reporter.onInit({ config: { maxWorkers: 3 } });
    reporter.onTestRunStart([red, green, browser]);
    for (const m of [red, green]) reporter.onTestModuleQueued(m);
    for (const m of [red, green]) reporter.onTestModuleEnd(m);
    const feed = new FileFeed();
    const text = readFileSync(fileEventsFile(file), "utf8");
    feed.feed(text.slice(0, 40));
    feed.feed(text.slice(40));
    expect(feed.list).toEqual([
      "infra:tools/tests/a.test.ts",
      "unit:packages/core/b.test.ts",
      "browser:packages/ui/c.browser.test.tsx",
    ]);
    expect(feed.workers).toBe(3);
    expect(feed.running.size).toBe(0);
    expect(feed.ended.get("unit:packages/core/b.test.ts")).toMatchObject({
      tests: 1,
      red: 0,
      ms: expect.any(Number),
    });
    expect(feed.reds).toMatchObject([
      {
        key: "infra:tools/tests/a.test.ts",
        tests: 1,
        reds: [{ name: "s > broken", message: "expected 1" }],
      },
    ]);
  });

  it("lets the Vitest reporter count the tests and the red files and tests", () => {
    const file = join(dir, "v.json");
    const reporter = reporterTo({ file });
    reporter.onTestRunStart([{}, {}, {}]);
    const result = (state: string) => ({ result: () => ({ state }) });
    reporter.onTestCaseResult(result("passed"));
    reporter.onTestCaseResult(result("failed"));
    reporter.onTestCaseResult(result("failed"));
    reporter.onTestModuleEnd({ state: () => "failed" });
    reporter.onTestCaseResult(result("passed"));
    reporter.onTestModuleEnd({ state: () => "passed" });
    reporter.onTestRunEnd();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      done: 2,
      total: 3,
      tests: 4,
      red: 1,
      redTests: 2,
    });
  });

  it("says turbo is done once it printed its tasks line, and counts its reds", () => {
    const tracker = new Tracker(null);
    tracker.feed("web:lint: cache miss, executing a1\n");
    tracker.feed(" Tasks:    31 successful, 33 total\n");
    expect(tracker.snapshot().parts.turbo).toEqual({
      done: 33,
      total: 33,
      exact: true,
      finished: true,
      red: 2,
    });
    expect(shown(tracker)).toEqual(["turbo 33/33 fertig, 2 rot"]);
  });

  it("counts an e2e test red until a retry of it passes", () => {
    const tracker = new Tracker(null);
    tracker.feed(
      "Running 3 tests using 1 worker\n  ✘  1 [chromium] › a (1s)\n  ×  2 [chromium] › b (1s)\n  ✓  3 [chromium] › c (1s)\n",
    );
    expect(tracker.snapshot().parts.e2e).toMatchObject({
      done: 3,
      red: 2,
      finished: true,
    });
    tracker.feed("  ✓  1 [chromium] › a (retry #1) (1s)\n");
    expect(tracker.snapshot().parts.e2e).toMatchObject({ done: 3, red: 1 });
  });

  it("counts the retry of dop check beside the e2e run, by its units", () => {
    const file = join(dir, "counts.json");
    const tracker = new Tracker(file, () => 0);
    tracker.feed(
      "Running 2 tests using 1 worker\n  ✓  1 e2e/a.spec.ts:1:1 › a (1s)\n  ✘  2 e2e/a b.spec.ts:2:1 › group › b (1s)\n",
    );
    expect(tracker.reds()).toMatchObject([
      { file: "e2e/a b.spec.ts", name: "group › b" },
    ]);
    writeFileSync(
      retryProgressFile(file),
      JSON.stringify({ done: 0, total: 3, red: 0 }),
    );
    tracker.feed(
      "Running 1 test using 1 worker\n  ✓  1 e2e/a b.spec.ts:2:1 › group › b (1s)\n",
    );
    expect(tracker.snapshot().parts["e2e"]).toMatchObject({
      done: 2,
      total: 2,
      red: 1,
      finished: false,
      retry: { done: 0, total: 3 },
    });
  });

  it("keeps the main e2e count when the runner retries a red test alone", () => {
    const tracker = new Tracker(null);
    tracker.feed(
      [
        "Running 3 tests using 2 workers",
        "  ✓  1 [chromium] › a (1s)",
        "  ✘  2 [chromium] › b (1s)",
        "  ✘  3 [chromium] › c (1s)",
        "  2 failed",
        "e2e: isolated retry of b.spec.ts::b",
        "Running 1 test using 1 worker",
        "  ✓  1 [chromium] › b (1s)",
        "e2e: isolated retry of c.spec.ts::c",
        "Running 1 test using 1 worker",
        "",
      ].join("\n"),
    );
    expect(tracker.snapshot().parts.e2e).toMatchObject({
      done: 3,
      total: 3,
      red: 2,
      finished: false,
      retry: { done: 1, total: 2, red: 0 },
    });
    expect(shown(tracker)).toEqual(["e2e 3/3, 2 rot → retry 1/2"]);
    tracker.feed("  ✘  1 [chromium] › c (1s)\n");
    expect(shown(tracker)).toEqual(["e2e 3/3, 2 rot → retry 2/2, 1 rot"]);
  });

  it("keeps the main Vitest count when the isolated retry counts into its own file", () => {
    const file = join(dir, "vitest.json");
    const tracker = new Tracker(file);
    writeFileSync(
      file,
      JSON.stringify({
        done: 1949,
        total: 1949,
        tests: 11816,
        red: 1,
        redTests: 1,
      }),
    );
    const main = "vitest 1949/1949 dateien, 11816 tests, 1 rot (1 test)";
    expect(shown(tracker)).toEqual([main]);
    const retry = retryProgressFile(file);
    expect(retry).not.toBe(file);
    writeFileSync(
      retry,
      JSON.stringify({ done: 0, total: 1, tests: 0, red: 0, redTests: 0 }),
    );
    const running = tracker.snapshot().parts.vitest;
    expect(running).toMatchObject({ done: 1949, total: 1949, finished: false });
    expect(shown(tracker)).toEqual([`${main} → retry 0/1`]);
    writeFileSync(
      retry,
      JSON.stringify({ done: 1, total: 1, tests: 4, red: 0, redTests: 0 }),
    );
    expect(shown(tracker)).toEqual([`${main} → retry 1/1 grün`]);
    writeFileSync(
      retry,
      JSON.stringify({ done: 1, total: 1, tests: 4, red: 1, redTests: 1 }),
    );
    expect(shown(tracker)).toEqual([`${main} → retry 1/1, 1 rot`]);
  });

  it("gives a finished part its duration and the running one its time so far", () => {
    const tracker = new Tracker(null);
    tracker.feed(
      "web:lint: cache miss, executing a1\n Tasks:    33 successful, 33 total\nRunning 348 tests using 3 workers\n  ✓  1 [chromium] › a (1s)\n",
    );
    const now = 3_600_000;
    const timed = measure(tracker.snapshot(), undefined, 1_000_000, {
      now,
      parts: {
        turbo: { start: now - 1_500_000, last: now - 960_000 },
        e2e: { start: now - 180_000, last: now - 10_000 },
      },
    });
    expect(timed.shown).toEqual([
      "turbo 33/33 fertig (9 min)",
      "e2e 1/348, 0 rot, seit 3 min",
    ]);
  });

  it("scales a part's past time by its count, so a bigger run than the last is no overrun", () => {
    const tracker = new Tracker(null);
    tracker.feed("Tasks:    33 successful, 33 total\n");
    const snapshot = tracker.snapshot();
    snapshot.parts.vitest = {
      done: 1000,
      total: 1000,
      exact: true,
      finished: true,
    };
    const past = {
      wallMs: 600_000,
      parts: {
        turbo: { total: 33, ms: 60_000 },
        vitest: { total: 100, ms: 120_000 },
        e2e: { total: 100, ms: 400_000 },
      },
    };
    // vitest ran 10x the files: its 2 min weigh 20 min, so e2e's 400 s are the smaller rest.
    expect(measure(snapshot, past, 1_800_000, {}).fraction).toBeCloseTo(
      (60 + 1200) / (60 + 1200 + 400),
    );
  });
});
