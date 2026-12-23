import { describe, expect, it } from "vitest";
import {
  launch,
  playwrightAdapter,
} from "../../src/dop_check/runtime/runner/playwright-adapter.mjs";
import { retryPlan } from "../../src/dop_check/runtime/runner/retry.mjs";
import type { OutcomeTest } from "../../src/dop_check/runtime/runner/adapters.mjs";

const { framework } = playwrightAdapter;

describe("the start of a Playwright whose config knows nothing of dop check", () => {
  const RUN = {
    DOP_CHECK_RUN_DIR: "/runs/r",
    DOP_CHECK_PLAYWRIGHT_WORKERS: "3",
  };

  it("prints its reds, leaves its report and artefacts in the run folder and takes the run's workers", () => {
    const { args, env } = launch(["test", "a.spec.ts"], RUN);
    expect(args).toEqual([
      "test",
      "a.spec.ts",
      "--reporter=list,json",
      "--output=/runs/r/test-results",
      "--workers=3",
    ]);
    expect(env["PLAYWRIGHT_JSON_OUTPUT_FILE"]).toBe("/runs/r/results.json");
  });

  it("keeps what the call says itself", () => {
    const said = ["--reporter", "html,line", "--output=mine", "-j2"];
    expect(launch(["test", ...said], RUN).args).toEqual([
      "test",
      ...said,
      "--reporter=html,line,json",
    ]);
  });

  it("adds no report and no output folder to a run without a run folder", () => {
    const { args, env } = launch(["test"], {});
    expect(args).toEqual(["test", "--reporter=list"]);
    expect(env).not.toHaveProperty("PLAYWRIGHT_JSON_OUTPUT_FILE");
  });
});

describe("a red Playwright test alone", () => {
  it("runs as the run ran it, without what selected, repeated or reported there", () => {
    const run = [
      "cli.js",
      "test",
      ...["--project", "one", "two", "--config=c.ts", "/e2e/a\\.spec\\.ts$"],
      ...["-g", "deep", "--shard=1/2", "-x", "--retries", "2", "--headed"],
      ...["--timeout", "9", "--reporter=line", "-j4", "--repeat-each=3"],
    ];
    expect(framework.alone(run, ["^/r/a$:3:5"], { configured: true })).toEqual([
      ...["cli.js", "test", "--config=c.ts", "--headed", "--timeout", "9"],
      ...["--retries=0", "--workers=1", "^/r/a$:3:5"],
    ]);
  });

  it("takes the tests it kept from running along, and is no candidate when only such are left", () => {
    const test = (
      id: string,
      status: OutcomeTest["status"],
      unit = id,
    ): OutcomeTest => ({
      id,
      file: "a",
      lane: "e2e",
      status,
      unit,
      select: ["--project=one", id],
    });
    const ran = (tests: OutcomeTest[]) =>
      retryPlan({ ended: true, problems: [], tests });
    expect(
      ran([
        test("first", "failed"),
        test("second", "unreached", "first"),
        test("left out", "skipped"),
      ]),
    ).toMatchObject([
      {
        name: "first",
        select: ["--project=one", "first", "second"],
        tests: [{ id: "first" }, { id: "second" }],
      },
    ]);
    expect(ran([test("second", "unreached")])).toBeNull();
  });
});
