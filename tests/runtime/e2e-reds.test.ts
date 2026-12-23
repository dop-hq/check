import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { E2E_PROJECT } from "./support/e2e-project.ts";
import { MadeUpProject } from "./support/made-up-project.ts";

/** A body that is red the first time it runs, by a file it leaves outside the checkout. */
const ONCE = `import { existsSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
const once = (name: string) => {
  const ran = existsSync(process.env.RAN + name);
  writeFileSync(process.env.RAN + name, "");
  expect(ran).toBe(true);
};
`;

describe(
  "the red e2e tests of a project without rules",
  { timeout: 60_000 },
  () => {
    let project: MadeUpProject;
    const at = (path: string) => join("app", path);
    beforeEach(() => {
      project = new MadeUpProject(
        Object.fromEntries(
          Object.entries(E2E_PROJECT).map(([path, text]) => [at(path), text]),
        ),
      );
      project.installVitest("app");
    });
    afterEach(() => project.remove());
    const check = (...args: string[]) =>
      project.check(["e2e", ...args], {
        env: { RAN: join(project.dir, "ran-") },
        folder: "app",
      });

    it("name each red with its project, its place and what it expected", () => {
      project.write({
        [at("e2e/red.spec.ts")]:
          `import { expect, test } from "@playwright/test";
test.describe("a group", () => {
  test("adds", { tag: "@slow" }, async () => {
    await test.step("by hand", () => expect(1 + 1).toBe(3));
  });
});
`,
      });
      const { exit, out } = check("e2e/red.spec.ts");
      expect(exit).toBe(1);
      expect(out).toContain("reds: 2 in 1 groups");
      expect(out).toContain(
        "- assertion · e2e/red.spec.ts › a group › adds @slow › by hand [one] — Error: expect(received).toBe(expected)",
      );
      expect(out).toContain("(e2e/red.spec.ts:3)");
      expect(out).toMatch(/^ {4}Expected: 3\n {4}Received: 2$/m);
      expect(out).toContain("by hand [two words]");
      expect(out).toMatch(/error-context\.md/);
    });

    it("run a red test once more alone, and pass it only when that is green", () => {
      project.write({
        [at("e2e/once.spec.ts")]: `${ONCE}
test("loses its race", async ({}, info) => {
  await test.step("the race", () => once(info.project.name));
});
test("counts its runs", ({}, info) => {
  expect(existsSync(process.env.RAN + "counted" + info.project.name)).toBe(false);
  writeFileSync(process.env.RAN + "counted" + info.project.name, "");
});
`,
      });
      const flaky = check("e2e/once.spec.ts");
      expect(flaky.exit, flaky.out).toBe(0);
      expect(flaky.out).toContain(
        "flaky: 2 passed on an isolated retry: e2e/once.spec.ts::loses its race [one]; e2e/once.spec.ts::loses its race [two words]",
      );
      expect(flaky.out).toContain("reds: none");
      expect(flaky.out).toMatch(/2\/4 passed/);
      const again = check("e2e/once.spec.ts", "--fresh");
      expect(again.exit).toBe(1);
      expect(again.out).toContain("counts its runs [one]");
      expect(again.out).not.toContain("loses its race");
    });

    it("run the rest of a serial group with its red test, and list only that as flaky", () => {
      project.write({
        [at("e2e/serial.spec.ts")]: `${ONCE}
test.describe.serial("in order", () => {
  test("first", () => once("first"));
  test("second", () => writeFileSync(process.env.RAN + "second", ""));
});
`,
      });
      const { exit, out } = check("e2e/serial.spec.ts", "--project=one");
      expect(exit, out).toBe(0);
      expect(existsSync(join(project.dir, "ran-second"))).toBe(true);
      expect(out).toContain(
        "flaky: 1 passed on an isolated retry: e2e/serial.spec.ts::in order > first [one]\n",
      );
    });

    it("name a file that does not load, and run nothing again", () => {
      project.write({ [at("e2e/broken.spec.ts")]: 'import "./missing.ts";\n' });
      const { exit, out, folder: runFolder } = check();
      expect(exit).toBe(1);
      expect(out).toMatch(
        /- setup · the run — .*missing\.ts.* from .*broken\.spec\.ts/,
      );
      expect(readFileSync(join(runFolder, "log.txt"), "utf8")).not.toMatch(
        /ISOLATED RETRY|isolated retry/,
      );
    });
  },
);
