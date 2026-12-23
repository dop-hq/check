import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_RETRY_UNITS,
  RETRY_BUDGET_MS,
  RETRY_UNIT_MS,
  greenAlone,
  retryPlan,
  retryReds,
  runRetried,
} from "../../src/dop_check/runtime/runner/retry.mjs";
import {
  retryFlags,
  vitestAdapter,
} from "../../src/dop_check/runtime/runner/vitest-adapter.mjs";

const ROOT = join(import.meta.dirname, "../..");
const RUNNER = join(ROOT, "src/dop_check/runtime/runner");
const red = (extra = {}) => ({
  reason: "failed",
  unhandled: 0,
  failed: ["tests/a.test.ts"],
  tests: [{ file: "tests/a.test.ts", name: "a > b" }],
  ...extra,
});
const { framework } = vitestAdapter;

/** What a run says of its tests when Vitest's reporter left `said`. */
const outcomeOf = (said: object | null) => {
  const dir = mkdtempSync(join(tmpdir(), "vitest-outcome-"));
  try {
    const file = join(dir, "outcome.json");
    if (said) writeFileSync(file, JSON.stringify(said));
    return framework.outcome(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const planOf = (said: object | null) =>
  retryPlan(outcomeOf(said))?.map((unit) => unit.name) ?? null;
const aloneEnv = (env: NodeJS.ProcessEnv) =>
  framework.leavesAlone(env, { dir: "/tmp" }).env;

describe("the isolated retry of a red unit-test file", () => {
  let dir: string;
  let ledger: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vitest-retry-"));
    ledger = join(dir, "ledger.jsonl");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const settle = (
    outcome: object,
    codes: Record<string, number>,
    env: NodeJS.ProcessEnv = {},
  ) => {
    const ran: string[] = [];
    return retryReds({
      outcome: outcomeOf(outcome),
      env: { DOP_CHECK_FLAKY_LEDGER: ledger, ...env },
      sha: "abc1234",
      runDir: "/runs/x",
      write: () => {},
      run: async ({ name }) => {
        ran.push(name);
        return (codes[name] ?? 0) === 0;
      },
    }).then((result) => ({ ...result, ran }));
  };

  it("retries only a run whose reds all belong to test files", () => {
    expect(planOf(red())).toEqual(["tests/a.test.ts"]);
    expect(planOf(red({ unhandled: 1 }))).toBeNull();
    expect(planOf(red({ reason: "interrupted" }))).toBeNull();
    expect(planOf(red({ failed: [] }))).toBeNull();
    expect(
      planOf(
        red({
          failed: Array.from(
            { length: MAX_RETRY_UNITS + 1 },
            (_, i) => `t${String(i)}.test.ts`,
          ),
        }),
      ),
    ).toBeNull();
    expect(planOf(null)).toBeNull();
  });

  it("takes a run alone as green only when each red test passed in the report it left", () => {
    const [unit] = retryPlan(outcomeOf(red())) ?? [];
    if (!unit) throw new Error("no unit");
    const after = (status: string) =>
      outcomeOf(
        red({
          reason: "passed",
          failed: [],
          tests: [{ file: "tests/a.test.ts", name: "a > b", status }],
        }),
      );
    expect(greenAlone(unit, 0, null)).toBe(true);
    expect(greenAlone(unit, 1, null)).toBe(false);
    expect(greenAlone(unit, 0, after("passed"))).toBe(true);
    expect(greenAlone(unit, 1, after("passed"))).toBe(false);
    expect(greenAlone(unit, 0, after("skipped"))).toBe(false);
    expect(greenAlone(unit, 0, { ended: true, problems: [], tests: [] })).toBe(
      false,
    );
  });

  it("retries on every machine whose no-retry switch is off, under CI too when it says so", async () => {
    expect((await settle(red(), {})).ran).toEqual(["tests/a.test.ts"]);
    expect((await settle(red(), {}, { CI: "true" })).ran).toEqual([]);
    expect(
      (await settle(red(), {}, { CI: "true", DOP_CHECK_NO_RETRY: "0" })).ran,
    ).toEqual(["tests/a.test.ts"]);
    expect((await settle(red(), {}, { DOP_CHECK_NO_RETRY: "1" })).ran).toEqual(
      [],
    );
  });

  it("runs a Vitest part with an outcome file, then its red files alone, and passes it when they are green", async () => {
    const started: NodeJS.ProcessEnv[] = [];
    const alone: string[] = [];
    const code = await runRetried({
      framework,
      env: { DOP_CHECK_FLAKY_LEDGER: ledger },
      write: () => {},
      start: async (extra: NodeJS.ProcessEnv) => {
        started.push(extra);
        writeFileSync(
          extra["DOP_CHECK_VITEST_OUTCOME"] ?? "",
          JSON.stringify(red()),
        );
        return 1;
      },
      retry: async ({ select }) => {
        alone.push(...select);
        return 0;
      },
    });
    expect(code).toBe(0);
    expect(started).toHaveLength(1);
    expect(alone).toEqual(["tests/a.test.ts"]);
    expect(readFileSync(ledger, "utf8")).toContain("tests/a.test.ts::a > b");
    const strict = await runRetried({
      framework,
      env: { CI: "true", DOP_CHECK_FLAKY_LEDGER: ledger },
      write: () => {},
      start: async (extra: NodeJS.ProcessEnv) => {
        started.push(extra);
        return 1;
      },
      retry: async () => 0,
    });
    expect(strict).toBe(1);
    expect(started[1]?.["DOP_CHECK_VITEST_OUTCOME"]).toBeUndefined();
  });

  it("passes the run when every red file is green alone, and ledgers each failed test", async () => {
    const result = await settle(red(), {});
    expect(result.passed).toBe(true);
    expect(result.ran).toEqual(["tests/a.test.ts"]);
    const rows = readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows).toEqual([
      expect.objectContaining({
        lane: "unit",
        test: "tests/a.test.ts::a > b",
        sha: "abc1234",
        run: "/runs/x",
      }),
    ]);
  });

  it("ledgers a failed test under the lane of its project", async () => {
    const outcome = red({
      failed: ["apps/web/a.test.tsx", "tests/a.test.ts"],
      tests: [
        { file: "apps/web/a.test.tsx", name: "x", project: "integration" },
        { file: "tests/a.test.ts", name: "y" },
      ],
    });
    await settle(outcome, {});
    const rows = readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows.map((r) => [r.test, r.lane])).toEqual([
      ["apps/web/a.test.tsx::x", "integration"],
      ["tests/a.test.ts::y", "unit"],
    ]);
  });

  it("ledgers a red file without a failed test under its file's project", async () => {
    const outcome = red({
      failed: ["apps/web/a.test.tsx"],
      tests: [],
      projects: { "apps/web/a.test.tsx": "web-host" },
    });
    await settle(outcome, {});
    const rows = readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows.map((r) => [r.test, r.lane])).toEqual([
      ["apps/web/a.test.tsx::*", "web-host"],
    ]);
  });

  it("keeps the run red while a file is red alone too, and still ledgers the file that passed", async () => {
    const outcome = red({
      failed: ["tests/a.test.ts", "tests/b.test.ts"],
      tests: [
        { file: "tests/a.test.ts", name: "x" },
        { file: "tests/b.test.ts", name: "y" },
      ],
    });
    const result = await settle(outcome, { "tests/b.test.ts": 1 });
    expect(result.passed).toBe(false);
    const rows = readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).test);
    expect(rows).toEqual(["tests/a.test.ts::x"]);
  });

  it("retries only while the retry budget has time for a file, and the file it has none for stays red", async () => {
    let now = 0;
    const ran: string[] = [];
    const files = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"];
    const result = await retryReds({
      outcome: outcomeOf(red({ failed: files, tests: [] })),
      env: { DOP_CHECK_FLAKY_LEDGER: ledger },
      write: () => {},
      // every rerun takes the whole budget bar one file's reckoning
      clock: () => now,
      budgetMs: RETRY_BUDGET_MS,
      run: async ({ name }) => {
        ran.push(name);
        now += RETRY_BUDGET_MS - RETRY_UNIT_MS + 1;
        return true;
      },
    });
    expect(ran).toEqual(["tests/a.test.ts"]);
    expect(result.skipped).toEqual(["tests/b.test.ts", "tests/c.test.ts"]);
    expect(result.passed).toBe(false);
  });

  it("hands a vitest retry the project and config the run chose and nothing else", () => {
    expect(
      retryFlags([
        "--project",
        "unit",
        "tests/a.test.ts",
        "--config=x.mts",
        "--reporter=dot",
        "-c",
        "y.mts",
      ]),
    ).toEqual(["--project", "unit", "--config=x.mts", "-c", "y.mts"]);
  });

  it("keeps the run red and names ledger and test when the ledger cannot be written", async () => {
    const result = await settle(red(), {}, { DOP_CHECK_FLAKY_LEDGER: dir });
    expect(result.passed).toBe(false);
    expect(result.error).toContain(dir);
    expect(result.error).toContain("tests/a.test.ts::a > b");
  });

  /** One start of the stand-in Vitest. */
  type Start = { args: string[]; workers: string; folder: string };

  /**
   * Run the body of a `test` call over a stand-in Vitest whose first start is red in one file and
   * whose later ones are green.
   */
  const testBody = (args: string[], spec: object = {}) => {
    const vitest = join(dir, "vitest.mjs");
    const starts = join(dir, "starts.jsonl");
    writeFileSync(
      vitest,
      `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const first = !existsSync(${JSON.stringify(starts)});
appendFileSync(${JSON.stringify(starts)}, JSON.stringify({ args: process.argv.slice(2), workers: process.env.DOP_CHECK_VITEST_MAX_WORKERS, folder: process.env.DOP_CHECK_RUN_DIR }) + "\\n");
if (first) {
  console.log(" FAIL  |unit| tests/a.test.ts > a > b");
  writeFileSync(process.env.DOP_CHECK_VITEST_OUTCOME, ${JSON.stringify(JSON.stringify(red()))});
  process.exit(1);
}
`,
    );
    const run = spawnSync(
      process.execPath,
      [join(RUNNER, "run-burst-body.mjs")],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"],
          DOP_CHECK_FLAKY_LEDGER: ledger,
          DOP_CHECK_SPEC: JSON.stringify({
            kind: "test",
            adapter: "vitest",
            configured: true,
            expect: ["vitest"],
            wrap: true,
            cwd: ROOT,
            root: ROOT,
            command: process.execPath,
            args: [vitest, "run", ...args],
            need: 3,
            budget: 6,
            ...spec,
          }),
        },
      },
    );
    return {
      code: run.status,
      starts: readFileSync(starts, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Start),
    };
  };

  it("is what the body of a test run does after a red run: the file alone on one worker", () => {
    const run = testBody(["tests/a.test.ts", "--project", "unit"]);
    expect(run.code).toBe(0);
    expect(run.starts.map((s) => [s.args, s.workers])).toEqual([
      [["run", "tests/a.test.ts", "--project", "unit"], "3"],
      [["run", "--project", "unit", "tests/a.test.ts"], "1"],
    ]);
    expect(readFileSync(ledger, "utf8")).toContain("tests/a.test.ts::a > b");
  });

  it("counts every red file of the run, and names the one that runs now", async () => {
    const progress = join(dir, "counts.json");
    const told = () =>
      JSON.parse(readFileSync(join(dir, "counts.retry.json"), "utf8"));
    const seen: unknown[] = [];
    await retryReds({
      outcome: outcomeOf(red({ failed: ["a.test.ts", "b.test.ts"] })),
      env: {
        DOP_CHECK_FLAKY_LEDGER: ledger,
        DOP_CHECK_PROGRESS_FILE: progress,
      },
      write: () => {},
      run: ({ name }) => {
        seen.push(told());
        return Promise.resolve(name !== "a.test.ts");
      },
    });
    expect([...seen, told()]).toEqual([
      { done: 0, total: 2, red: 0, file: "a.test.ts" },
      { done: 1, total: 2, red: 1, file: "b.test.ts" },
      { done: 2, total: 2, red: 1 },
    ]);
    // a file run alone counts into no file of the run
    expect(
      aloneEnv({ DOP_CHECK_PROGRESS_FILE: progress })[
        "DOP_CHECK_PROGRESS_FILE"
      ],
    ).toBe("");
  });

  it("retries on one worker on a dedicated runner too, whatever count the run had", () => {
    expect(
      aloneEnv({
        DOP_CHECK_DEDICATED_RUNNER: "1",
        DOP_CHECK_VITEST_MAX_WORKERS: "8",
      })["DOP_CHECK_VITEST_MAX_WORKERS"],
    ).toBe("1");
  });

  it("runs the retry bare under --digest, past the run wrapper, and lets its report reach the log", () => {
    const folder = join(dir, "run");
    const run = testBody(["tests/a.test.ts"], { folder, digest: true });
    expect(run.code).toBe(0);
    // the first run's results.json and run.json stay the run's report
    expect(run.starts.map((s) => s.folder)).toEqual([folder, ""]);
    expect(
      JSON.parse(readFileSync(join(folder, "run.json"), "utf8")),
    ).toMatchObject({ outcome: "failed" });
    const log = readFileSync(join(folder, "log.txt"), "utf8");
    expect(log).toContain(" FAIL  |unit| tests/a.test.ts > a > b");
    expect(log).toMatch(/^FLAKY .*\n {2}- tests\/a\.test\.ts::a > b$/m);
  });

  /** Run Vitest as a project without a config for `dop check` gets it, over one test file. */
  const plainRun = (files: string[] | null, body: string) => {
    writeFileSync(
      join(dir, "vitest.config.mjs"),
      "export default { test: { globals: true } };\n",
    );
    writeFileSync(join(dir, "a.test.js"), body);
    const args = [
      join(RUNNER, "retry.mjs"),
      "vitest",
      "--launch",
      join(ROOT, "node_modules/vitest/vitest.mjs"),
      ...(files ? ["related", "--run", ...files] : ["run"]),
    ];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOP_CHECK_FLAKY_LEDGER: ledger,
      DOP_CHECK_NO_RETRY: "0",
    };
    // What the outer run set for itself is no part of this one.
    for (const name of [
      "DOP_CHECK_VITEST_OUTCOME",
      "DOP_CHECK_PROGRESS_FILE",
      "DOP_CHECK_RUN_DIR",
      "VITEST",
    ])
      delete env[name];
    return spawnSync(process.execPath, args, {
      cwd: dir,
      env,
      encoding: "utf8",
    });
  };
  const redOnlyOnce = `import { existsSync, writeFileSync } from "node:fs";
it("loses its race once", () => {
  const ranBefore = existsSync("ran");
  writeFileSync("ran", "");
  expect(ranBefore).toBe(true);
});
`;

  it.each([
    ["the whole suite", null],
    ["the files Vitest relates", ["a.test.js"]],
  ])(
    "is what a run that adds its own reporters does too, over %s",
    (_what, files) => {
      const { status, stderr } = plainRun(files, redOnlyOnce);
      expect(stderr).toContain("  - a.test.js::loses its race once\n");
      expect(status).toBe(0);
      expect(readFileSync(ledger, "utf8")).toContain(
        "a.test.js::loses its race once",
      );
    },
    30_000,
  );

  it("leaves such a run red when the file is red alone too", () => {
    const { status, stderr } = plainRun(
      null,
      'it("stays red", () => expect(1).toBe(2));\n',
    );
    expect(stderr).toContain("RED ON THE ISOLATED RETRY (a real red)");
    expect(status).not.toBe(0);
  }, 30_000);
});
