import { existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MadeUpProject,
  TO_TARGET,
  withRules,
} from "./support/made-up-project.ts";

/** A body that prints a Vitest failure and ends with the code its first argument names. */
const BODY = `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [code = "0"] = process.argv.slice(2);
const folder = process.env.DOP_CHECK_RUN_DIR;
console.log("noise of the run in", existsSync("only-here.txt") ? "the checkout" : "a copy");
if (code !== "0") console.log([
  " FAIL  |unit| tests/a.test.ts > the head > shrinks",
  "AssertionError: expected 28 to be 32 // Object.is equality",
  " ❯ tests/a.test.ts:41:20",
].join("\\n"));
if (folder) writeFileSync(join(folder, "results.json"), JSON.stringify({ numTotalTests: 3, numPassedTests: code === "0" ? 3 : 2, testResults: [] }));
process.exit(Number(code));
`;

describe("a call of dop check", { timeout: 60_000 }, () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject(withRules(BODY));
  });
  afterEach(() => project.remove());

  it("prints a digest in place of the log, which stays in the run folder", () => {
    const { exit, out, folder } = project.check(["test", "1"]);
    expect(exit).toBe(1);
    expect(out).not.toContain("noise of the run");
    expect(out).toContain("command: dop check test 1 ");
    expect(out).toMatch(/result: exit 1 · .*2\/3 passed/);
    expect(out).toContain("reds: 1 in 1 groups");
    expect(out).toContain(
      "- assertion · tests/a.test.ts › the head › shrinks — AssertionError: expected 28 to be 32",
    );
    expect(out).toContain("settled: 1 here");
    expect(readFileSync(join(folder, "log.txt"), "utf8")).toContain(
      "noise of the run",
    );
    expect(existsSync(join(folder, "stream.txt"))).toBe(false);
    for (const file of ["run.json", "handback.md", "load.tsv", "plan.json"])
      expect(existsSync(join(folder, file)), file).toBe(true);
  });

  it("prints the output as it comes with --log, and no digest", () => {
    const { exit, out } = project.check(["test", "--log"]);
    expect(exit).toBe(0);
    expect(out).toContain("noise of the run");
    expect(out).not.toContain("result:");
  });

  it("runs on a target what dop-burst sends there, and brings the record home without its log", () => {
    project.write({ ".gitignore": "only-here.txt\n", "only-here.txt": "" });
    const { exit, out, folder } = project.check(["test", "1"], {
      env: { FAKE_ROUTE: TO_TARGET },
    });
    expect(exit).toBe(1);
    expect(out).not.toContain("noise of the run");
    expect(out).toContain("place: far");
    expect(out).toContain("reds: 1 in 1 groups");
    expect(out).toContain("settled: 1 target");
    const record = JSON.parse(readFileSync(join(folder, "run.json"), "utf8"));
    expect(record.place.at).toBe("target");
    expect(record.parts).toEqual([
      expect.objectContaining({
        name: "tests",
        where: "target",
        result: "red",
        passed: 2,
        total: 3,
      }),
    ]);
  });

  it("keeps what a target said where its log did not come home", () => {
    const { folder } = project.check(["test", "1"], {
      env: { FAKE_ROUTE: TO_TARGET, FAKE_LOSE: "log.txt" },
    });
    expect(readFileSync(join(folder, "log.txt"), "utf8")).toContain(
      "noise of the run",
    );
  });

  it.each([
    ["0", 0, "green"],
    ["1", 1, "red"],
    ["78", 78, "not-run"],
  ])(
    "records a target's part by the code %s where no record came home",
    (says, code, result) => {
      const { exit, folder } = project.check(["test", says], {
        env: { FAKE_ROUTE: TO_TARGET, FAKE_LOSE: "run.json" },
      });
      expect(exit).toBe(code);
      const record = JSON.parse(readFileSync(join(folder, "run.json"), "utf8"));
      expect(record.parts).toEqual([
        expect.objectContaining({ name: "tests", where: "target", result }),
      ]);
    },
  );

  it.each([76, 78, 79])(
    "ends with dop-burst's own %i and claims no red",
    (code) => {
      const { exit, out, folder } = project.check(["test"], {
        env: { FAKE_EXIT: String(code) },
      });
      expect(exit).toBe(code);
      expect(out).not.toMatch(/reds: \d/);
      expect(existsSync(join(folder, "log.txt"))).toBe(false);
    },
  );

  it("answers without a run what the rules answer", () => {
    const { exit, out } = project.check(["nothing"]);
    expect([exit, out]).toEqual([0, "nothing to run\n"]);
    expect(project.folders()).toEqual([]);
  });

  it("gives a green run on a target no verdict when its rules do not settle it", () => {
    const { exit, err } = project.check(["test"], {
      env: { RULES_SETTLE: "fail", FAKE_ROUTE: TO_TARGET },
    });
    expect(exit).toBe(78);
    expect(err).toContain("the rules did not settle this run");
  });

  it.each([
    ["another version of the format", { version: 1 }, "version 1, not 2"],
    ["an adapter it does not know", { adapter: "jest" }, "jest"],
  ])("runs nothing over a plan with %s", (_what, over, said) => {
    const { exit, err } = project.check(["test"], {
      env: { RULES_PLAN: JSON.stringify(over) },
    });
    expect(exit).toBe(78);
    expect(err).toContain(said);
    expect(project.folders()).toEqual([]);
  });

  it("starts the body itself on CI, without dop-burst", () => {
    const { exit } = project.check(["test"], { env: { CI: "true" } });
    expect(exit).toBe(0);
    expect(existsSync(project.calls)).toBe(false);
  });

  it("writes nothing into the run folder of a run around it", () => {
    const outer = join(project.dir, "outer");
    project.check(["test", "--log"], { env: { DOP_BURST_ARTIFACTS: outer } });
    expect(existsSync(outer)).toBe(false);
  });

  it("removes a test run's folder after three days, and no other kind's", () => {
    const old = new Date(Date.now() - 4 * 86_400_000);
    for (const name of [
      "2026-01-01-abcdef1-test-0900",
      "2026-01-01-abcdef1-e2e-0900",
    ]) {
      mkdirSync(join(project.runs, name), { recursive: true });
      utimesSync(join(project.runs, name), old, old);
    }
    project.check(["test"]);
    expect(project.folders()).not.toContain("2026-01-01-abcdef1-test-0900");
    expect(project.folders()).toContain("2026-01-01-abcdef1-e2e-0900");
  });
});
