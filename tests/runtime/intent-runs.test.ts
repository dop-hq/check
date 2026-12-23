import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MadeUpProject, TO_TARGET } from "./support/made-up-project.ts";

/** One test file for either framework: `red` tests fail, the others pass. */
const tests = (from: string, names: Record<string, boolean>) =>
  `import { expect, test } from "${from}";
${Object.entries(names)
  .map(
    ([name, red]) =>
      `test("${name}", () => expect(${String(!red)}).toBe(true));`,
  )
  .join("\n")}
`;
const VITEST = { kind: "test", from: "vitest", at: "tests/a.test.ts", in: "" };
const PLAYWRIGHT = {
  kind: "e2e",
  from: "@playwright/test",
  at: "e2e/a.spec.ts",
  in: " [one]",
};

describe.each([VITEST, PLAYWRIGHT])(
  "the intent of a $kind run",
  { timeout: 60_000 },
  (framework) => {
    let project: MadeUpProject;
    const { kind, from, at } = framework;
    beforeEach(() => {
      project = new MadeUpProject({
        "package.json": '{ "type": "module" }\n',
        ".gitignore": "node_modules\n",
        "vitest.config.ts": `export default { test: { include: ["tests/**"] } };\n`,
        "playwright.config.ts": `export default { testDir: "e2e", projects: [{ name: "one" }] };\n`,
        [at]: tests(from, { adds: true, "adds twice": true }),
      });
      project.installVitest();
    });
    afterEach(() => project.remove());
    const check = (...args: string[]) => project.check([kind, ...args]);
    const record = (folder: string) =>
      JSON.parse(readFileSync(join(folder, "run.json"), "utf8"));

    it.each([
      ["here", {}],
      ["on a target", { FAKE_ROUTE: TO_TARGET }],
    ])("is met by reds that had to be red, %s", (_where, env) => {
      const { exit, out, folder } = project.check(
        [kind, "--intent", "red", at],
        { env },
      );
      expect(exit, out).toBe(0);
      expect(out).toContain("intent: red · met\n");
      expect(out).toContain("reds: none\nred as expected: 2 in 1 groups\n");
      expect(out).toContain(`${at} › adds`);
      expect(readFileSync(join(folder, "log.txt"), "utf8")).not.toMatch(
        /isolated retry/i,
      );
      expect(record(folder)).toMatchObject({
        outcome: "passed",
        exit_code: 0,
        intent: "red",
        intent_check: {
          holds: true,
          expected_red: [
            `${at}::adds${framework.in}`,
            `${at}::adds twice${framework.in}`,
          ],
        },
      });
    });

    it("is not met by a green test, which the digest names", () => {
      project.write({ [at]: tests(from, { adds: true, "is there": false }) });
      const { exit, out, folder } = check("--intent=red", at);
      expect(exit).toBe(1);
      expect(out).toContain("intent: red · not met\n");
      expect(out).toContain(
        `green, expected red: 1: ${at}::is there${framework.in}\n`,
      );
      expect(record(folder).outcome).toBe("failed");
      // all green, so the framework itself has nothing to say
      project.write({ [at]: tests(from, { "is there": false }) });
      expect(check("--intent=red", at).exit).toBe(1);
    });

    it("tells a red that was expected from one that was not", () => {
      const other = at.replace("a.", "b.");
      project.write({ [other]: tests(from, { subtracts: true }) });
      const expected = [
        "--expect-red",
        "a.::adds",
        "--expect-red",
        "a.::twice",
      ];
      const both = check("--intent", "regression", ...expected);
      expect(both.exit).toBe(1);
      expect(both.out).toMatch(/reds: 1 in 1 groups\n.*subtracts/);
      expect(both.out).toContain("red as expected: 2 in 1 groups");
      const log = readFileSync(join(both.folder, "log.txt"), "utf8");
      expect(log).toMatch(/RED ON THE ISOLATED RETRY.*b\./);
      expect(log).not.toMatch(/RED ON THE ISOLATED RETRY.*a\./);
      project.write({ [other]: tests(from, { subtracts: false }) });
      const one = check("--intent", "regression", ...expected);
      expect(one.exit, one.out).toBe(0);
    });

    it("is not met by a file that does not load", () => {
      project.write({ [at]: `import "./missing.ts";\n` });
      const { exit, out } = check("--intent", "red", at);
      expect(exit).toBe(1);
      expect(out).toContain("intent: red · not met");
      expect(out).toMatch(/- setup · .*missing/);
    });

    it("holds on a machine that runs nothing again", () => {
      const strict = { env: { DOP_CHECK_NO_RETRY: "1" } };
      expect(project.check([kind, "--intent", "red", at], strict).exit).toBe(0);
      expect(project.check([kind, "--intent", "wip", at], strict).exit).toBe(1);
    });

    it("covers the tests a pattern selects, and no other", () => {
      project.write({ [at]: tests(from, { adds: true, "is there": false }) });
      const grep = kind === "test" ? "-t" : "--grep";
      const { exit, out } = check("--intent", "red", at, grep, "adds");
      expect(exit, out).toBe(0);
    });
  },
);

describe("a call whose intent cannot be held", () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject({
      "package.json": '{ "type": "module" }\n',
      ".gitignore": "node_modules\n",
    });
    project.installVitest();
    project.git("checkout", "-q", "-b", "work");
  });
  afterEach(() => project.remove());

  it("ends with 64 where the flag cannot be read", () => {
    const { exit, err } = project.check(["test", "--intent", "green"]);
    expect(exit).toBe(64);
    expect(err).toContain("--intent takes red, wip, regression");
  });

  it("is no green one where nothing changed that a test could reach", () => {
    const { exit, err } = project.check(["related", "--intent", "red"]);
    expect(exit).toBe(1);
    expect(err).toContain("nothing ran");
    expect(project.check(["related", "--intent", "wip"]).exit).toBe(0);
  });
});
