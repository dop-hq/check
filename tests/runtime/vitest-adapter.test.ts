import { describe, expect, it } from "vitest";
import {
  launchArgs,
  vitestAdapter,
} from "../../src/dop_check/runtime/runner/vitest-adapter.mjs";

const RUN = {
  DOP_CHECK_RUN_DIR: "/run",
  DOP_CHECK_PROGRESS_FILE: "/run/p.json",
  DOP_CHECK_VITEST_OUTCOME: "/run/o.json",
  DOP_CHECK_VITEST_MAX_WORKERS: "3",
};
const OURS = [
  "--reporter=/dir/vitest-progress-reporter.mjs",
  "--reporter=/dir/vitest-outcome-reporter.mjs",
  "--reporter=json",
  "--outputFile.json=/run/results.json",
];

describe("the Vitest of a project that knows nothing of dop check", () => {
  it("gets the reporters and the worker count the run asks for, before the call's own words", () => {
    expect(launchArgs(["related", "--run", "a.ts"], RUN, "/dir")).toEqual([
      "related",
      "--reporter=default",
      ...OURS,
      "--maxWorkers=3",
      "--run",
      "a.ts",
    ]);
  });

  it("keeps what the call says of reporters, of its report and of workers", () => {
    const args = ["--reporter=dot", "--outputFile=x.json", "--maxWorkers", "1"];
    expect(launchArgs(["run", ...args], RUN, "/dir")).toEqual([
      "run",
      ...OURS.slice(0, 2),
      ...args,
    ]);
  });

  it("starts as it would alone where the run asks for nothing", () => {
    expect(launchArgs(["run", "a.ts"], {}, "/dir")).toEqual(["run", "a.ts"]);
  });
});

describe("the Vitest of a project whose config reads the environment", () => {
  const command = (argv: string[], counted: boolean) =>
    vitestAdapter.framework.command(argv, {
      configured: true,
      counted,
      dir: "/dir",
    });

  it("names the counting reporter only where the call replaces the config's reporters", () => {
    expect(command(["v.mjs", "run"], true)).toEqual(["v.mjs", "run"]);
    const own = ["v.mjs", "run", "--reporter=dot"];
    expect(command(own, true)).toEqual([...own, OURS[0]]);
    expect(command(own, false)).toEqual(own);
  });
});
