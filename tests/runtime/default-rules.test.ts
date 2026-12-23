import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MadeUpProject, TO_TARGET } from "./support/made-up-project.ts";

const MODULE = "export const two = () => 2;\n";
const reaches = (path: string, wanted: number) =>
  `import { expect, it } from "vitest";
import { two } from "${path}";
it("counts to two", () => expect(two()).toBe(${String(wanted)}));
`;
const PROJECT = {
  "package.json": '{ "type": "module" }\n',
  ".gitignore": "node_modules\n",
  "src/two.ts": MODULE,
  "src/lone.ts": "export const lone = 1;\n",
  "tests/two.test.ts": reaches("../src/two", 2),
  "tests/other.test.ts": `import { it } from "vitest";\nit("stands alone", () => {});\n`,
};
/** Red once, then green, by a file it leaves outside the checkout. */
const FLAKY = `import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
it("loses its race once", () => {
  const ran = existsSync(process.env.RAN);
  writeFileSync(process.env.RAN, "");
  expect(ran).toBe(true);
});
`;

/** `project` holds its package at `folder` of the checkout, empty for the root. */
describe.each([
  ["the root", ""],
  ["a folder", "app"],
])(
  "a project without rules in %s of its checkout",
  { timeout: 60_000 },
  (_where, folder) => {
    let project: MadeUpProject;
    const at = (path: string) => join(folder, path);
    beforeEach(() => {
      project = new MadeUpProject(
        Object.fromEntries(
          Object.entries(PROJECT).map(([path, text]) => [at(path), text]),
        ),
      );
      project.installVitest(folder);
      project.git("checkout", "-q", "-b", "work");
    });
    afterEach(() => project.remove());
    const check = (args: string[], env: NodeJS.ProcessEnv = {}, sub = "") =>
      project.check(args, { env, folder: join(folder, sub) });

    it("runs its whole suite, or the files named from the caller's folder", () => {
      const all = check(["test"]);
      expect(all.exit, all.out + all.err).toBe(0);
      expect(all.out).toMatch(/result: exit 0 · .*2\/2 passed/);
      expect(check(["test", "two.test.ts"], {}, "tests").out).toMatch(
        /1\/1 passed/,
      );
    });

    it("runs on a target the same way", () => {
      const { exit, out, err } = check(["test"], { FAKE_ROUTE: TO_TARGET });
      expect(exit, out + err).toBe(0);
      expect(out).toMatch(/parts: tests 2\/2 green/);
    });

    it("runs the tests that reach what changed, committed or not", () => {
      project.write({ [at("src/two.ts")]: `${MODULE}// changed\n` });
      expect(check(["related"]).out).toMatch(/1\/1 passed/);
      project.commit("change");
      expect(check(["related"]).out).toMatch(/1\/1 passed/);
      expect(
        check(["related", at("tests/other.test.ts").replace(/^app\//, "")]).out,
      ).toMatch(/1\/1 passed/);
    });

    it("says so when nothing changed, and when no test reaches the change", () => {
      const nothing = check(["related"]);
      expect(nothing.exit).toBe(0);
      expect(nothing.out).toContain("nothing ran");
      expect(project.folders()).toEqual([]);
      project.write({ [at("src/lone.ts")]: "export const lone = 2;\n" });
      const none = check(["related"]);
      expect(none.exit).toBe(0);
      expect(none.out).toContain("no test reaches these files");
    });

    it("runs the whole suite over a change Vitest cannot follow", () => {
      project.write({ [at("package.json")]: '{ "type": "module", "x": 1 }\n' });
      const { out, err } = check(["related"]);
      expect(out).toMatch(/2\/2 passed/);
      expect(err).toContain("package.json changed");
    });

    it("runs a red file once more alone, and passes it only when that is green", () => {
      project.write({ [at("tests/two.test.ts")]: reaches("../src/two", 3) });
      const red = check(["test"]);
      expect(red.exit).toBe(1);
      expect(red.out).toContain("tests/two.test.ts › counts to two");
      project.write({ [at("tests/two.test.ts")]: FLAKY });
      const flaky = check(["test"], { RAN: join(project.dir, "ran") });
      expect(flaky.exit, flaky.out).toBe(0);
      expect(flaky.out).toContain("flaky: 1 passed on an isolated retry");
      expect(flaky.out).toContain("reds: none");
    });
  },
);

describe("a call the default rules cannot read", () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject(PROJECT);
  });
  afterEach(() => project.remove());

  it.each([
    [["lint"], "no kind «lint»"],
    [["test", "--watch"], "--watch never ends"],
    [["related", "src/none.ts"], "src/none.ts is none"],
  ])("ends %j with 64 and runs nothing", (args, said) => {
    project.installVitest();
    const { exit, err } = project.check(args);
    expect(exit).toBe(64);
    expect(err).toContain(said);
    expect(project.folders()).toEqual([]);
  });

  it("names the missing Vitest", () => {
    const { exit, err } = project.check(["test"]);
    expect(exit).toBe(64);
    expect(err).toContain("Vitest is not installed");
  });
});
