import { describe, expect, it } from "vitest";
import {
  checkIntent,
  readIntent,
  retriable,
  type Intent,
} from "../../src/dop_check/runtime/runner/run-intent.mjs";
import type { OutcomeTest } from "../../src/dop_check/runtime/runner/adapters.mjs";

const test = (
  name: string,
  status: OutcomeTest["status"],
  file = "tests/a.test.ts",
): OutcomeTest => ({
  id: `${file}::${name}`,
  file,
  lane: "unit",
  status,
  unit: file,
  select: [file],
});
const ended = (...tests: OutcomeTest[]) => ({
  ended: true,
  problems: [] as string[],
  tests,
});
const intent = (
  name: Intent["name"],
  expectRed: string[] = [],
  files: string[] | null = null,
): Intent => ({ name, expectRed, files });

describe("the intent of a call", () => {
  it("is read from its flags, in either spelling, and leaves the rest", () => {
    expect(
      readIntent([
        "a.ts",
        "--intent=regression",
        "--expect-red",
        "a::b=c",
        "--bail",
        "--expect-red=d::e",
      ]),
    ).toEqual({
      intent: { name: "regression", expectRed: ["a::b=c", "d::e"] },
      rest: ["a.ts", "--bail"],
    });
    expect(readIntent(["a.ts"])).toEqual({ intent: null, rest: ["a.ts"] });
  });

  it.each([
    [["--intent", "green"]],
    [["--intent"]],
    [["--expect-red", "a title"]],
    [["--expect-red", "::a title"]],
    [["--expect-red=a.ts::"]],
  ])("is refused in %j", (args) => {
    expect(() => readIntent(args)).toThrow(/takes/);
  });
});

describe("a run that has to be red", () => {
  it("keeps to it only when every test is", () => {
    const red = intent("red");
    expect(checkIntent(red, ended(test("a", "failed")))).toMatchObject({
      holds: true,
      expected_red: ["tests/a.test.ts::a"],
    });
    expect(
      checkIntent(
        red,
        ended(
          test("a", "failed"),
          test("b", "passed"),
          test("c", "skipped"),
          test("d", "unreached"),
        ),
      ),
    ).toMatchObject({
      holds: false,
      unexpected_green: ["tests/a.test.ts::b"],
      unexpected_skip: ["tests/a.test.ts::c", "tests/a.test.ts::d"],
    });
  });

  it("takes no broken run for a red one", () => {
    const red = intent("red");
    const holds = (outcome: Parameters<typeof checkIntent>[1]) =>
      checkIntent(red, outcome).holds;
    const a = test("a", "failed");
    expect(holds(null)).toBe(false);
    expect(holds(ended())).toBe(false);
    expect(holds({ ...ended(a), ended: false })).toBe(false);
    expect(holds({ ...ended(a), problems: ["no server"] })).toBe(false);
    // a file that did not load
    expect(checkIntent(red, ended(a, test("*", "failed")))).toMatchObject({
      holds: false,
      unexpected_red: ["tests/a.test.ts::*"],
    });
  });

  it("misses a file it names that has no test in the run", () => {
    const run = ended(test("a", "failed"));
    const check = (...files: string[]) =>
      checkIntent(intent("red", [], files), run);
    expect(check("app/tests/a.test.ts").holds).toBe(true);
    expect(check("tests/a.test.ts", "tests/b.test.ts")).toMatchObject({
      holds: false,
      missing: ["tests/b.test.ts"],
    });
  });

  it("runs nothing again", () => {
    expect(retriable(intent("red"), ended(test("a", "failed")))).toBeNull();
  });
});

describe("a run that names its reds", () => {
  const named = intent("regression", ["a.test.ts::group › adds"]);

  it("is green with just those", () => {
    expect(
      checkIntent(
        named,
        ended(test("group > adds", "failed"), test("b", "passed")),
      ).holds,
    ).toBe(true);
  });

  it("is red with another, with one of them green, and with one it does not find", () => {
    expect(
      checkIntent(
        named,
        ended(test("group > adds", "failed"), test("b", "failed")),
      ),
    ).toMatchObject({ holds: false, unexpected_red: ["tests/a.test.ts::b"] });
    expect(
      checkIntent(named, ended(test("group > adds", "passed"))),
    ).toMatchObject({ holds: false });
    expect(checkIntent(named, ended(test("b", "passed")))).toMatchObject({
      holds: false,
      missing: ["a.test.ts::group › adds"],
    });
  });

  it("means the test of just that title where there is one", () => {
    const reds = (entry: string) =>
      checkIntent(
        intent(null, [entry]),
        ended(
          test("group > adds [one]", "failed"),
          test("group > adds twice [one]", "failed"),
        ),
      ).expected_red.length;
    expect(reds("a.test::adds")).toBe(1);
    expect(reds("a.test::add")).toBe(2);
    expect(reds("a.test::adds twice [one]")).toBe(1);
  });

  it("runs only what is alone in its unit again", () => {
    const other = test("c", "failed", "tests/c.test.ts");
    const run = ended(
      test("group > adds", "failed"),
      test("b", "failed"),
      other,
    );
    expect(retriable(named, run)?.tests).toEqual([other]);
    expect(
      checkIntent(named, run, { green: ["tests/c.test.ts"] }).unexpected_red,
    ).toEqual(["tests/a.test.ts::b"]);
  });

  it("stays red where the retry's green does not count", () => {
    expect(
      checkIntent(named, ended(test("group > adds", "failed")), {
        error: "the ledger cannot be written",
      }).holds,
    ).toBe(false);
  });
});

it("leaves the result of a run that wants no red to its tests", () => {
  for (const name of ["wip", "regression"] as const) {
    const run = ended(test("a", "failed"));
    expect(checkIntent(intent(name), run).holds).toBeNull();
    expect(retriable(intent(name), run)).toBe(run);
  }
});
