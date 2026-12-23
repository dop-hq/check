import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileEventsFile } from "../../src/dop_check/runtime/runner/file-feed.mjs";
import {
  KEPT_FILE,
  PROGRESS_LINE,
  startBurstProgress,
  yardstick,
} from "../../src/dop_check/runtime/runner/burst-progress.mjs";
import { TURBO_TOTAL_PREFIX } from "../../src/dop_check/runtime/runner/turbo-adapter.mjs";

const past = (total: number, ms: number) => ({
  wallMs: ms,
  parts: { turbo: { total, ms }, e2e: { total: 10, ms } },
});

describe("the progress of a run through dop-burst", () => {
  it("prints a line when the counts change, with the share done and the rest", () => {
    let now = 1_000_000;
    const lines: string[] = [];
    const progress = startBurstProgress({
      write: (line) => lines.push(line),
      past: { wallMs: 60_000, parts: { turbo: { total: 4, ms: 60_000 } } },
      tickMs: 60_000,
      clock: () => now,
    });
    progress.tick();
    expect(lines).toEqual([]);
    progress.feed("core:lint: cache miss, executing 1\n");
    now += 10_000;
    progress.tick();
    progress.tick();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(JSON.parse(lines[0]?.slice(PROGRESS_LINE.length) ?? "")).toEqual({
      at: 1010,
      percent: 25,
      rest_seconds: 30,
      finish_at: 1040,
      spread_seconds: null,
      pace: null,
      uncounted: [],
      lanes: [
        {
          kind: "checks",
          done: 1,
          total: 4,
          exact: false,
          finished: false,
          red: 0,
          started_at: 1000,
          finish_at: 1060,
        },
      ],
      running: [
        {
          kind: "checks",
          file: "core:lint",
          since: 1000,
          usual_seconds: null,
        },
      ],
      reds: [],
      parts: { turbo: { done: 1, total: null, exact: false, finished: false } },
      text: "turbo 1/~4 gestartet, seit 10 s · ~25 % · rest ~30 s",
    });
    progress.feed(" Tasks:    3 successful, 4 total\n");
    expect(progress.stop(1)).toMatchObject({ green: false, ran: null });
    expect(lines).toHaveLength(2);
  });

  it("shows the counts without a share while a part it will count is unknown", () => {
    const lines: string[] = [];
    const progress = startBurstProgress({
      write: (line) => lines.push(line),
      expect: ["turbo", "vitest"],
      tickMs: 60_000,
    });
    progress.feed(
      "• Running check in 2 packages\n Tasks:    2 successful, 2 total\n",
    );
    progress.tick();
    progress.stop(0);
    const line = JSON.parse((lines.at(-1) ?? "").slice(PROGRESS_LINE.length));
    expect(line).toMatchObject({
      percent: null,
      rest_seconds: null,
      uncounted: ["vitest"],
    });
    expect(line.text).toMatch(/^turbo /);
    expect(line.text).not.toMatch(/%|rest/);
  });

  it("tells per kind of work what is done, what runs, what is red and when it ends", () => {
    let now = 1_000_000;
    const lines: string[] = [];
    const ms: Record<string, number> = {
      "unit:a.test.ts": 10_000,
      "unit:b.test.ts": 10_000,
      "infra:c.test.ts": 40_000,
    };
    const progress = startBurstProgress({
      write: (line) => lines.push(line),
      expect: ["turbo", "vitest"],
      usual: {
        of: (key) => (ms[key] ? { ms: ms[key], tests: 5 } : null),
        speed: null,
        miss: 0.1,
      },
      tickMs: 60_000,
      clock: () => now,
    });
    const say = (event: object) =>
      appendFileSync(
        fileEventsFile(progress.file),
        `${JSON.stringify({ at: now, ...event })}\n`,
      );
    const count = (done: number) =>
      writeFileSync(
        progress.file,
        JSON.stringify({ done, total: 3, tests: done * 5, red: done }),
      );
    const last = () =>
      JSON.parse((lines.at(-1) ?? "").slice(PROGRESS_LINE.length));
    say({ list: Object.keys(ms) });
    count(0);
    for (const start of Object.keys(ms)) say({ start });
    now += 10_000;
    say({
      end: "unit:a.test.ts",
      tests: 5,
      ms: 10_000,
      red: 1,
      reds: [{ name: "a holds", message: "expected 1 to be 2" }],
    });
    count(1);
    progress.tick();
    // b counts as nearly done (9.5 s), a as done and c by its 10 s: 29.5 s of 60 s in 10 s of
    // wall time, but c alone needs 30 s more.
    expect(last()).toMatchObject({
      percent: 25,
      rest_seconds: 30,
      finish_at: 1040,
      spread_seconds: 3,
      lanes: [
        {
          kind: "unit",
          done: 1,
          total: 2,
          red: 1,
          tests: 5,
          tests_total: 10,
          finished: false,
          started_at: 1000,
          finish_at: 1040,
        },
        { kind: "infra", done: 0, total: 1, red: 0, tests: 0, tests_total: 5 },
      ],
      running: [
        { kind: "unit", file: "b.test.ts", since: 1000, usual_seconds: 10 },
        { kind: "infra", file: "c.test.ts", since: 1000, usual_seconds: 40 },
      ],
      reds: [
        {
          kind: "unit",
          file: "a.test.ts",
          name: "a holds",
          message: "expected 1 to be 2",
          at: 1010,
        },
      ],
    });
    // Counts that cannot be read for a moment are the last ones, not none.
    writeFileSync(progress.file, "");
    now += 6_000;
    progress.tick();
    expect(last().parts.vitest).toMatchObject({ done: 1, total: 3 });
    const kept = progress.stop(1);
    expect(kept?.green).toBe(false);
    expect(kept?.ran).toBeNull();
  });

  it("measures a remote run against the same target first and only over the parts it runs", () => {
    const history = {
      full: past(1, 1000),
      "full@gcp": past(3, 3000),
    };
    expect(yardstick(history, "full", "gcp", ["turbo"])).toEqual({
      whole: true,
      wallMs: 3000,
      parts: { turbo: { total: 3, ms: 3000 } },
    });
    expect(yardstick(history, "full", "other")?.parts["turbo"]?.total).toBe(1);
    expect(yardstick(history, "full", null)?.parts["turbo"]?.total).toBe(1);
    expect(
      yardstick({ full: past(1, 1000) }, "full", "gcp")?.parts["turbo"]?.total,
    ).toBe(1);
    expect(yardstick({}, "full", "gcp")).toBeNull();
  });

  it("keeps progress lines whole, the command's exit code and a green run's counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "burst-progress-"));
    const run = (script: string) =>
      spawnSync(
        process.execPath,
        [
          join(
            import.meta.dirname,
            "../../src/dop_check/runtime/runner",
            "run-burst-progress.mjs",
          ),
          ...["--keep", dir, "--log", join(dir, "part.txt")],
          ...["--", process.execPath, "-e", script],
        ],
        { encoding: "utf8" },
      );
    try {
      const red = run("process.stdout.write('half'); process.exit(3)");
      expect(red.status).toBe(3);
      expect(red.stdout).toBe("half\n");
      const green = run(
        "console.log('Running 2 tests using 1 worker'); console.log('  ✓  1 [chromium] › a.spec.ts:1:1 › a (5ms)')",
      );
      expect(green.status).toBe(0);
      const printed = green.stdout.trimEnd().split("\n").at(-1) ?? "";
      expect(printed.startsWith(PROGRESS_LINE)).toBe(true);
      expect(readFileSync(join(dir, "part.txt"), "utf8")).not.toContain(
        PROGRESS_LINE,
      );
      const kept = JSON.parse(readFileSync(join(dir, KEPT_FILE), "utf8"));
      expect(kept.snapshot.parts.e2e).toMatchObject({ done: 1, total: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names active non-cached turbo tasks in running until turbo finishes", () => {
    let now = 100_000;
    const lines: string[] = [];
    const progress = startBurstProgress({
      write: (line) => lines.push(line),
      clock: () => now,
      tickMs: 60_000,
    });
    const last = () => JSON.parse(lines.at(-1)!.slice(PROGRESS_LINE.length));

    progress.feed("core:lint: cache hit, replaying logs aaa\n");
    progress.feed("web:build: cache bypass, force executing bbb\n");
    now = 105_000;
    progress.feed("desktop:check-types: cache miss, executing ccc\n");
    now = 110_000;
    progress.feed("web:build: ✓ built in 10.00s\n");
    progress.tick();
    expect(last().running).toEqual([
      { kind: "checks", file: "web:build", since: 100, usual_seconds: null },
      {
        kind: "checks",
        file: "desktop:check-types",
        since: 105,
        usual_seconds: null,
      },
    ]);

    now = 120_000;
    progress.feed(" Tasks:    3 successful, 3 total\n");
    progress.tick();
    expect(last().running).toEqual([]);
    progress.stop(0);
  });

  it("uses an exact turbo total from turbo-total before the first task finishes", () => {
    const lines: string[] = [];
    const progress = startBurstProgress({
      write: (line) => lines.push(line),
      clock: () => 100_000,
      tickMs: 60_000,
    });
    const last = () => JSON.parse(lines.at(-1)!.slice(PROGRESS_LINE.length));

    progress.feed(`${TURBO_TOTAL_PREFIX}40\n`);
    progress.tick();
    expect(last().lanes).toEqual([
      expect.objectContaining({
        kind: "checks",
        done: 0,
        total: 40,
        exact: true,
        finished: false,
      }),
    ]);
    progress.stop(0);
  });
});
