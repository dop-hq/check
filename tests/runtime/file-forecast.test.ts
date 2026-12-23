import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { forecast } from "../../src/dop_check/runtime/runner/file-forecast.mjs";
import {
  HERE,
  keepTimes,
  packTimes,
  unpackTimes,
  usualOn,
} from "../../src/dop_check/runtime/runner/file-times.mjs";

const dir = mkdtempSync(join(tmpdir(), "file-times-"));
const env = { DOP_CHECK_RUNS_DIR: dir };
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const usual = (ms: Record<string, number>, speed: number | null = null) => ({
  of: (key: string) => (ms[key] ? { ms: ms[key], tests: 1 } : null),
  speed,
  miss: null,
});

const ended = (keys: string[]) =>
  new Map(keys.map((key) => [key, { at: 0, tests: 1, ms: 1, red: 0 }]));

describe("the forecast of a run", () => {
  it("weighs a file by its usual time, not as one of many", () => {
    const list = ["slow", "a", "b", "c"];
    const told = forecast(
      { list, running: new Map(), ended: ended(["a", "b", "c"]), since: 0 },
      usual({ slow: 70_000, a: 10_000, b: 10_000, c: 10_000 }),
      30_000,
    );
    expect(told.share).toBeCloseTo(0.3);
    expect(told.restMs).toBeCloseTo(70_000);
  });

  it("starts from the runner's usual speed and is never through before the longest file", () => {
    const list = ["slow", "a", "b"];
    const ms = { slow: 60_000, a: 30_000, b: 30_000 };
    const at = (speed: number) =>
      forecast(
        { list, running: new Map(), ended: new Map(), since: 0 },
        usual(ms, speed),
        0,
      ).restMs;
    expect(at(1.5)).toBeCloseTo(80_000);
    expect(at(8)).toBe(60_000);
  });

  it("takes the rest from the speed the run shows", () => {
    const list = Array.from({ length: 20 }, (_, i) => `f${String(i)}`);
    const rest = (elapsed: number) =>
      forecast(
        {
          list,
          running: new Map(),
          ended: ended(list.slice(0, 10)),
          since: 0,
        },
        usual(Object.fromEntries(list.map((key) => [key, 10_000]))),
        elapsed,
      ).restMs;
    // Half the work is done, so the rest takes as long as it took, above the longest file.
    expect(rest(25_000)).toBeCloseTo(25_000);
    expect(rest(50_000)).toBeCloseTo(50_000);
  });

  it("tells a rest once most files are known", () => {
    const told = forecast(
      {
        list: ["a", "b", "x"],
        running: new Map(),
        ended: ended(["a"]),
        since: 0,
      },
      usual({ a: 1000, b: 1000 }),
      1000,
    );
    expect(told.restMs).toBeGreaterThan(0);
  });

  it("tells no rest while most files are unknown", () => {
    const told = forecast(
      {
        list: ["a", "x", "y"],
        running: new Map(),
        ended: ended(["x"]),
        since: 0,
      },
      usual({ a: 1000 }),
      5000,
    );
    expect(told.restMs).toBeNull();
    expect(told.share).toBeCloseTo(1 / 3);
  });

  it("remembers the last five times per file and runner, and carries them to another machine", () => {
    for (const ms of [90_000, 1000, 2000, 3000, 4000, 5000])
      keepTimes(env, HERE, {
        files: [["unit:a.test.ts", 7, ms]],
        speed: 2,
        miss: 0.2,
      });
    keepTimes(env, "cloud", {
      files: [["unit:b.test.ts", 3, 8000]],
      speed: null,
      miss: null,
    });
    const here = usualOn(env, HERE);
    expect(here.of("unit:a.test.ts")).toEqual({ ms: 3000, tests: 7 });
    expect(here).toMatchObject({ speed: 2, miss: 0.2 });
    const there = unpackTimes(packTimes(env, "cloud"));
    // The cloud never ran it: the time here stands in.
    expect(there.of("unit:a.test.ts")).toEqual({ ms: 3000, tests: 7 });
    expect(there.of("unit:b.test.ts")).toEqual({ ms: 8000, tests: 3 });
    expect(there).toMatchObject({ speed: null, miss: null });
    expect(unpackTimes("nothing").of("unit:a.test.ts")).toBeNull();
  });

  it("takes a file's time on the runner itself before another runner's", () => {
    for (const [runner, ms] of [
      ["one", 1000],
      ["two", 9000],
    ] as const)
      keepTimes(env, runner, {
        files: [["unit:both.test.ts", 1, ms]],
        speed: null,
        miss: null,
      });
    expect(usualOn(env, "one").of("unit:both.test.ts")?.ms).toBe(1000);
    expect(usualOn(env, "two").of("unit:both.test.ts")?.ms).toBe(9000);
  });

  it("cuts what it carries to a size a command line takes", () => {
    keepTimes(env, "many", {
      files: Array.from({ length: 9000 }, (_, i) => [
        `unit:folder/file-${String(i)}.test.ts`,
        i % 40,
        (i * 7919) % 300_000,
      ]),
      speed: 3,
      miss: null,
    });
    const text = packTimes(env, "many");
    expect(text.length).toBeLessThanOrEqual(32_000);
    expect(unpackTimes(text).speed).toBe(3);
  });
});
