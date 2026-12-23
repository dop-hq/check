import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findMachinePath,
  machinePlaces,
} from "../../src/dop_check/runtime/caller/find-machine-path.mjs";

describe("a path only this machine has", () => {
  const root = join(homedir(), "repo");
  const places = machinePlaces(root, { DOP_CHECK_RUNS_DIR: "/srv/runs" });

  it("names the run folder, the home and the node of this machine in a body", () => {
    expect(
      findMachinePath(
        ["node", "tools/run-with-meta.mjs", "--dir", "/srv/runs/a-full"],
        places,
      ),
    ).toBe("/srv/runs/a-full");
    expect(findMachinePath(["node", `--x=${homedir()}/y`], places)).toBe(
      `--x=${homedir()}/y`,
    );
    expect(
      findMachinePath(
        ["node", join(dirname(process.execPath), "node"), "a.mjs"],
        places,
      ),
    ).toBe(join(dirname(process.execPath), "node"));
  });

  it("passes a body of paths relative to the checkout", () => {
    expect(
      findMachinePath(
        ["node", "tools/verify-lock.mjs", "full", "--", "a.ts"],
        places,
      ),
    ).toBeNull();
    // A path that only begins like a place is another place.
    expect(findMachinePath(["/srv/runs-other/x"], places)).toBeNull();
  });
});
