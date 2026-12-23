import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  digestText,
  groupReds,
  parseReds,
  pruneTestRuns,
  TEST_RUN_MAX_AGE_MS,
} from "../../src/dop_check/runtime/caller/run-digest.mjs";
import { DETAIL_LINES } from "../../src/dop_check/runtime/caller/diff-lines.mjs";

const VITEST_LOG = [
  "stdout | noise",
  " FAIL  |unit| apps/web/a.test.tsx > the head > shrinks",
  "AssertionError: expected 28 to be 32 // Object.is equality",
  " ❯ apps/web/a.test.tsx:41:20",
  " FAIL  |unit| apps/web/a.test.tsx > the head > grows",
  "AssertionError: expected 28 to be 32 // Object.is equality",
  " ❯ apps/web/a.test.tsx:52:20",
  " FAIL  |unit| packages/core/b.test.ts > loads",
  "Error: Cannot find module './missing'",
  " ❯ packages/core/b.test.ts:3:1",
].join("\n");

/** A Vitest failure as it prints for `toEqual`: the diff sits between the error line and the stack. */
const DIFF_LOG = [
  " FAIL  |unit| apps/web/list.test.tsx > the list > sorts by name",
  "AssertionError: expected [ 'b', 'a' ] to deeply equal [ 'a', 'b' ]",
  "",
  "- Expected",
  "+ Received",
  "",
  "  [",
  '-   "a",',
  '    "b",',
  '+   "a",',
  "  ]",
  "",
  " ❯ apps/web/list.test.tsx:12:20",
  "     10|",
  "     11|     const list = sorted(items);",
  "     12|     expect(list).toEqual(['a', 'b']);",
  "       |                  ^",
  "",
  "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
].join("\n");

const PLAYWRIGHT_LOG = [
  "  1) [chromium] › e2e/rail.spec.ts:720:5 › rail › a pinned tab keeps its place ──────",
  "    Error: expect(locator).toBeVisible() failed",
  "    Locator: getByRole('tab', { name: 'Figuren' })",
  "    Timeout: 5000ms",
].join("\n");

/** The one red of a log. */
const onlyRed = (log: string) => {
  const [red] = parseReds(log);
  if (!red) throw new Error("no red in this log");
  return red;
};

describe("the digest of a run", () => {
  it("reads the reds of a Vitest log and groups those that share a first error line", () => {
    const reds = parseReds(VITEST_LOG);
    expect(reds).toHaveLength(3);
    expect(reds[0]).toMatchObject({
      where: "apps/web/a.test.tsx › the head › shrinks",
      kind: "assertion",
      at: "apps/web/a.test.tsx:41",
    });
    expect(reds[2]?.kind).toBe("setup");
    const groups = groupReds(reds);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.tests).toHaveLength(2);
  });

  it("reads a Playwright red as a locator failure with its limit", () => {
    const red = onlyRed(PLAYWRIGHT_LOG);
    expect(red.where).toBe(
      "e2e/rail.spec.ts › rail › a pinned tab keeps its place [chromium]",
    );
    expect(red.kind).toBe("locator");
    expect(red.at).toBe("e2e/rail.spec.ts:720");
  });
});

describe("the diff of an assertion red", () => {
  const handback = (log: string, code = 1) =>
    digestText({
      command: "dop check test",
      folder: "/runs/f",
      sha: "abc",
      code,
      wallMs: 1000,
      waitedMs: 0,
      log,
      facts: { outcome: null, passed: null, total: null, artefacts: new Map() },
    }) as string;

  it("carries the expected and received lines under the red, up to the stack, so the log is not read", () => {
    const red = onlyRed(DIFF_LOG);
    expect(red.detail).toEqual([
      "- Expected",
      "+ Received",
      "  [",
      '-   "a",',
      '    "b",',
      '+   "a",',
      "  ]",
    ]);
    const out = handback(DIFF_LOG);
    expect(out).toContain('    +   "a",');
    expect(out).not.toContain("const list = sorted");
    expect(out).not.toContain("see /runs/f/log.txt");
  });

  it("cuts a long diff at DETAIL_LINES and names the log for the rest", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `-   "row ${i}",`);
    const log = DIFF_LOG.replace('-   "a",', rows.join("\n"));
    const red = onlyRed(log);
    expect(red.detail).toHaveLength(DETAIL_LINES);
    expect(red.detailMore).toBeGreaterThan(0);
    expect(handback(log)).toContain(
      `    … ${String(red.detailMore)} more lines in /runs/f/log.txt`,
    );
  });
});

/** A Vitest failure of a verify's log as turbo prints it: its task prefix, colours and the project badge (cut from a run on RWX). */
const TURBO_LOG = [
  "//:test: \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[42m unit \u001b[49m\u001b[39m apps/web/pen.test.tsx\u001b[2m > \u001b[22mEsc in an entry\u001b[2m > \u001b[22mcloses the picker first",
  "//:test: \u001b[31m\u001b[1mAssertionError\u001b[22m: a bare @ opens the picker: expected null not to be null\u001b[39m",
  "//:test: \u001b[36m \u001b[2m❯\u001b[22m apps/web/pen.test.tsx:\u001b[2m287:64\u001b[22m\u001b[39m",
].join("\n");

/** The local part of a verify whose e2e red passed alone (cut from the same run). */
const E2E_FLAKY_LOG = [
  "  1) [chromium] › e2e/rail.spec.ts:45:3 › a pinned entry › keeps its place ",
  "    Error: expect(locator).toContainText(expected) failed",
  "e2e: isolated retry of rail.spec.ts::a pinned entry > keeps its place",
  "  1 passed (3.9s)",
  "e2e: FLAKY (passed on an isolated retry, recorded in the flaky ledger; run passes for these, the build script counts each repeat):",
  "  - rail.spec.ts::a pinned entry > keeps its place",
].join("\n");

/** A retry report an infra test printed into the run's log: no test of this run. */
const FIXTURE_REPORT = [
  "FLAKY (passed on an isolated retry, recorded in the flaky ledger; run passes for these when no file stays red):",
  "  - tests/a.test.ts::a > b",
].join("\n");

describe("the reds a digest names", () => {
  /** A verify's handback over a log, with the reds its `results.json` names. */
  const handback = (log: string, code: number, report: string[] = []) =>
    digestText({
      command: "dop check verify",
      folder: "/runs/f",
      sha: "abc",
      code,
      wallMs: 1000,
      waitedMs: 0,
      log,
      facts: {
        outcome: "failed",
        passed: null,
        total: null,
        artefacts: new Map(),
        reds: report.map((where) => ({
          where,
          kind: "assertion",
          first: "AssertionError: from the report",
          at: "",
          detail: [],
          detailMore: 0,
        })),
      },
    }) as string;

  it("reads a red behind turbo's task prefix, colours and project badge", () => {
    // reds with one error stand as several FAIL lines over one block
    const [head = ""] = TURBO_LOG.split("\n");
    expect(parseReds(`${head}\n${TURBO_LOG}`)).toMatchObject([
      {
        where:
          "apps/web/pen.test.tsx › Esc in an entry › closes the picker first",
        kind: "assertion",
        first:
          "AssertionError: a bare @ opens the picker: expected null not to be null",
        at: "apps/web/pen.test.tsx:287",
      },
    ]);
  });

  it("names the red the report holds beside the one the log yields", () => {
    const out = handback(
      "  1) [chromium] › e2e/rail.spec.ts:45:3 › a pinned entry › keeps its place \n    Error: expect(locator).toBeVisible() failed",
      1,
      ["apps/web/pen.test.tsx › Esc › closes the picker first"],
    );
    expect(out).toContain("reds: 2 in 2 groups\n");
    expect(out).toContain("rail.spec.ts › a pinned entry › keeps its place");
    expect(out).toContain(
      "apps/web/pen.test.tsx › Esc › closes the picker first",
    );
  });

  it("lists a red the log and the report share once, as the log tells it", () => {
    const out = handback(TURBO_LOG, 1, [
      "apps/web/pen.test.tsx › Esc in an entry › closes the picker first",
    ]);
    expect(out).toContain("reds: 1 in 1 groups\n");
    expect(out).toContain("(apps/web/pen.test.tsx:287)");
  });

  it("knows a shared red by the end of its path when the run's tests stood in another checkout", () => {
    const test = "Esc in an entry › closes the picker first";
    const out = handback(TURBO_LOG, 1, [
      `/work/code-verify-checkout/apps/web/pen.test.tsx › ${test}`,
      `/work/code-verify-checkout/apps/web/rail.test.tsx › ${test}`,
    ]);
    expect(out).toContain("reds: 2 in 2 groups\n");
    expect(out).toContain("(apps/web/pen.test.tsx:287)");
    expect(out).toContain("/apps/web/rail.test.tsx › ");
  });

  it("lists an e2e red that passed alone as flaky, and the run's own red beside it", () => {
    const out = handback(`${TURBO_LOG}\n${E2E_FLAKY_LOG}`, 1);
    expect(out).toContain(
      "flaky: 1 passed on an isolated retry: rail.spec.ts::a pinned entry > keeps its place\n",
    );
    expect(out).toContain("reds: 1 in 1 groups\n");
    expect(out).toContain("- assertion · apps/web/pen.test.tsx › ");
  });

  it("lists a test flaky in one project as red in the other", () => {
    const head = (project: string) =>
      `  1) [${project}] › e2e/rail.spec.ts:45:3 › keeps its place ──\n    Error: x\n`;
    const flaky = (id: string) =>
      `${head("one")}${head("two")}FLAKY (passed on an isolated retry):\n  - ${id}\n`;
    const one = handback(flaky("e2e/rail.spec.ts::keeps its place [one]"), 1);
    expect(one).toContain("reds: 1 in 1 groups\n");
    expect(one).toContain("keeps its place [two]");
    // a list that names no project means the test in any
    expect(handback(flaky("rail.spec.ts::keeps its place"), 0)).toContain(
      "reds: none",
    );
  });

  it("names a red's files where they came home, not where the target had them", () => {
    const folder = mkdtempSync(join(tmpdir(), "run-digest-"));
    try {
      const there = "/there/out/keeps-its-place/error-context.md";
      const here = join(
        folder,
        "test-results/keeps-its-place/error-context.md",
      );
      mkdirSync(join(here, ".."), { recursive: true });
      writeFileSync(here, '# Page snapshot\n- button "Save" [active]\n');
      const report = {
        config: {
          configFile: "/there/app/playwright.config.ts",
          rootDir: "/there/app/e2e",
          projects: [{ outputDir: "/there/out" }],
        },
        suites: [
          {
            title: "rail.spec.ts",
            specs: [
              {
                title: "keeps its place",
                file: "rail.spec.ts",
                tests: [
                  {
                    projectName: "one",
                    status: "unexpected",
                    results: [
                      { attachments: [{ path: there }, { path: "/there/x" }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      writeFileSync(join(folder, "results.json"), JSON.stringify(report));
      const out = digestText({
        command: "dop check e2e",
        folder,
        sha: "abc",
        code: 1,
        wallMs: 1000,
        waitedMs: 0,
        log: "  1) [one] › e2e/rail.spec.ts:45:3 › keeps its place › a step ──\n    Error: x\n",
      });
      expect(out).toContain(
        `(e2e/rail.spec.ts:45) · focus on button "Save" · ${here} /there/x\n`,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("reads the name of a flaky test listed with the task that carries it", () => {
    const log = E2E_FLAKY_LOG.replace(
      "recorded in the flaky ledger; run passes for these, the build script counts each repeat",
      "listed in e2e-flaky.json; run passes for these, recorded in the flaky ledger",
    ).replace(/> keeps its place$/, "> keeps its place (TASK-12.3)");
    const out = handback(log, 0);
    expect(out).toContain(
      "flaky: 1 passed on an isolated retry: rail.spec.ts::a pinned entry > keeps its place\n",
    );
    expect(out).toContain("reds: none");
  });

  it("names as flaky only a test the run saw red, whatever report a test printed", () => {
    const out = handback(`${FIXTURE_REPORT}\n${E2E_FLAKY_LOG}`, 0);
    expect(out).toContain(
      "flaky: 1 passed on an isolated retry: rail.spec.ts::a pinned entry > keeps its place\n",
    );
  });
});

describe("the pruning of light test run folders", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "run-prune-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const now = new Date("2026-11-23T12:00:00Z");
  const folder = (name: string, ageMs: number) => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "log.txt"), "x");
    const at = new Date(now.getTime() - ageMs);
    utimesSync(dir, at, at);
  };

  it("removes test folders past the age and nothing else", () => {
    const old = TEST_RUN_MAX_AGE_MS + 60_000;
    folder("2026-11-15-6110ed7d7-test-0727", old);
    folder("2026-11-15-6110ed7d7-test-0727-2", old);
    folder("2026-11-15-nosha-test-1010", old);
    folder("2026-11-22-6110ed7d7-test-0727", 60_000);
    for (const kept of [
      "2026-11-15-6110ed7d7-verify",
      "2026-11-15-6110ed7d7-e2e-0727",
      "2026-11-15-6110ed7d7-related-0727",
      "2026-11-15-6110ed7d7-checks-0727",
      "build-m-44-2026-11-15",
      "2026-11-15-6110ed7d7-test-0727-notes",
    ])
      folder(kept, old);
    writeFileSync(join(root, "takeovers.tsv"), "x");
    const gone = pruneTestRuns({ root, now });
    expect(gone.sort()).toEqual([
      "2026-11-15-6110ed7d7-test-0727",
      "2026-11-15-6110ed7d7-test-0727-2",
      "2026-11-15-nosha-test-1010",
    ]);
    expect(readdirSync(root).sort()).toEqual([
      "2026-11-15-6110ed7d7-checks-0727",
      "2026-11-15-6110ed7d7-e2e-0727",
      "2026-11-15-6110ed7d7-related-0727",
      "2026-11-15-6110ed7d7-test-0727-notes",
      "2026-11-15-6110ed7d7-verify",
      "2026-11-22-6110ed7d7-test-0727",
      "build-m-44-2026-11-15",
      "takeovers.tsv",
    ]);
  });

  it("answers an empty list for a missing runs folder", () => {
    expect(pruneTestRuns({ root: join(root, "none"), now })).toEqual([]);
  });
});
