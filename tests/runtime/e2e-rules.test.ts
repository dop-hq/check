import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { E2E_PROJECT } from "./support/e2e-project.ts";
import { MadeUpProject, TO_TARGET } from "./support/made-up-project.ts";

describe.each([
  ["the root", ""],
  ["a folder", "app"],
])(
  "the e2e tests of a project without rules in %s of its checkout",
  { timeout: 60_000 },
  (_where, folder) => {
    let project: MadeUpProject;
    const at = (path: string) => join(folder, path);
    beforeEach(() => {
      project = new MadeUpProject(
        Object.fromEntries(
          Object.entries(E2E_PROJECT).map(([path, text]) => [at(path), text]),
        ),
      );
      project.installVitest(folder);
    });
    afterEach(() => project.remove());
    const check = (args: string[], env: NodeJS.ProcessEnv = {}, sub = "") =>
      project.check(["e2e", ...args], {
        env: { RAN: join(project.dir, "ran-"), ...env },
        folder: join(folder, sub),
      });

    it("run as a whole, and leave a record and a report in the run folder", () => {
      const all = check([]);
      expect(all.exit, all.out + all.err).toBe(0);
      expect(all.out).toMatch(/result: exit 0 · .*6\/6 passed/);
      const record = JSON.parse(
        readFileSync(join(all.folder, "run.json"), "utf8"),
      );
      expect(record).toMatchObject({
        kind: "e2e",
        outcome: "passed",
        tests_found: 6,
        env: { playwright: { projects: ["one", "two words"] }, vitest: null },
      });
      expect(existsSync(join(all.folder, "results.json"))).toBe(true);
      expect(project.git("status", "--porcelain")).toBe("");
    });

    it("run by the files, lines and projects the caller names from their folder", () => {
      expect(check(["s(x).spec.ts"], {}, "e2e/sub").out).toMatch(/2\/2 passed/);
      expect(check(["e2e/draw.spec.ts:3", "--project", "one"]).out).toMatch(
        /1\/1 passed/,
      );
      expect(check(["e2e/sub"]).out).toMatch(/2\/2 passed/);
      expect(check(["-g", "circle"]).out).toMatch(/2\/2 passed/);
    });

    it("run on a target the same way, whose artefacts are named where they came home", () => {
      const green = check(["e2e/draw.spec.ts"], { FAKE_ROUTE: TO_TARGET });
      expect(green.exit, green.out + green.err).toBe(0);
      expect(green.out).toMatch(/parts: e2e 4\/4 green/);
      project.write({
        [at("e2e/red.spec.ts")]:
          `import { expect, test } from "@playwright/test";
test("is red", async ({}, info) => {
  await info.attach("said", { body: "words", contentType: "text/plain" });
  expect(1).toBe(2);
});
`,
      });
      const red = check(["e2e/red.spec.ts", "--project=one"], {
        FAKE_ROUTE: TO_TARGET,
      });
      expect(red.exit).toBe(1);
      const context =
        / · (\S*\/test-results\/\S*error-context\.md)/.exec(red.out)?.[1] ?? "";
      expect(context.startsWith(red.folder), red.out).toBe(true);
      expect(existsSync(context)).toBe(true);
    });
  },
);

describe("an e2e call the default rules cannot read", () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject(E2E_PROJECT);
  });
  afterEach(() => project.remove());

  it.each([["--ui"], ["--ui-port=8080"], ["--debug"]])(
    "ends %s with 64 and runs nothing",
    (flag) => {
      project.installVitest();
      const { exit, err } = project.check(["e2e", flag]);
      expect(exit).toBe(64);
      expect(err).toContain(`${flag} waits for a person`);
      expect(project.folders()).toEqual([]);
    },
  );

  it("names the missing Playwright", () => {
    const { exit, err } = project.check(["e2e"]);
    expect(exit).toBe(64);
    expect(err).toContain("Playwright is not installed");
  });
});
