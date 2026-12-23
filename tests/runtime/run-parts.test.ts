import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Ended,
  MadeUpProject,
  TO_TARGET,
  withRules,
} from "./support/made-up-project.ts";

/** A body of two parts: it notes each as its argument says (`tests=red`) and ends with `exit`. */
const BODY = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const words = process.argv.slice(2);
const at = words.indexOf("--parts");
const only = at < 0 ? null : words[at + 1].split(",");
const said = Object.fromEntries(words.filter((w) => w.includes("=")).map((w) => w.split("=")));
const parts = ["tests", "pages"]
  .filter((name) => said[name] && (!only || only.includes(name)))
  .map((name) => ({ name, result: said[name] }));
writeFileSync(join(process.env.DOP_CHECK_RUN_DIR, "result.json"), JSON.stringify({ parts }));
process.exit(only && !only.includes("tests") ? Number(said.here ?? 0) : Number(said.exit ?? 0));
`;
const PLAN = {
  takesParts: true,
  partsMayStay: true,
  parts: ["tests", "pages"].map((name) => ({
    name,
    adapter: name === "tests" ? "vitest" : "playwright",
    lane: name,
    certain: true,
  })),
};
const KEEP_PAGES = JSON.stringify({ parts: { "all:pages": "local" } });

describe("a run of several parts on a target", { timeout: 60_000 }, () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject(withRules(BODY));
    project.env["FAKE_ROUTE"] = TO_TARGET;
    project.env["RULES_PLAN"] = JSON.stringify(PLAN);
  });
  afterEach(() => project.remove());
  const recorded = ({ folder }: Ended) => {
    const { place, parts } = JSON.parse(
      readFileSync(join(folder, "run.json"), "utf8"),
    ) as { place: { at: string }; parts: Record<string, string>[] };
    return [
      place.at,
      ...parts.map((p) => `${p["name"]} ${p["result"]} ${p["where"]}`),
    ];
  };

  it("is green when every part ran there green", () => {
    const run = project.check(["all", "tests=green", "pages=green"]);
    expect(run.exit, run.out + run.err).toBe(0);
    expect(recorded(run)).toEqual([
      "target",
      "tests green target",
      "pages green target",
    ]);
  });

  it("records on the target the parts a body notes on its own", () => {
    const run = project.check(["all", "tests=green", "pages=green"], {
      env: { RULES_PLAN: JSON.stringify({ ...PLAN, takesParts: false }) },
    });
    expect(run.exit, run.out + run.err).toBe(0);
    expect(recorded(run)).toEqual([
      "target",
      "tests green target",
      "pages green target",
    ]);
  });

  it("is red when a part was red, whatever its body ended with", () => {
    const run = project.check(["all", "tests=red", "pages=green"]);
    expect(run.exit).toBe(1);
  });

  it("has no verdict when a part it sent did not run there", () => {
    const run = project.check(["all", "tests=green"]);
    expect(run.exit).toBe(78);
    expect(recorded(run)).toContain("pages not-run target");
  });

  it("keeps here what the policy keeps here, and records where each part ran", () => {
    const run = project.check(["all", "tests=green", "pages=green"], {
      env: { FAKE_POLICY: KEEP_PAGES },
    });
    expect(run.exit, run.out + run.err).toBe(0);
    expect(run.out).toContain("place: far + here");
    expect(recorded(run)).toEqual([
      "split",
      "tests green target",
      "pages green here",
    ]);
  });

  it("is red when the part kept here is red over a green target", () => {
    const run = project.check(["all", "tests=green", "pages=red", "here=1"], {
      env: { FAKE_POLICY: KEEP_PAGES },
    });
    expect(run.exit).toBe(1);
  });
});
