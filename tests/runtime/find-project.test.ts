import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProject } from "../../src/dop_check/runtime/caller/find-project.mjs";
import { VERSION } from "../../src/dop_check/runtime/runner/version.mjs";

describe("the project a call is made in", () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "find-project-")));
    mkdirSync(join(dir, "app/src"), { recursive: true });
    writeFileSync(join(dir, "app/package.json"), "{}");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const config = (value: unknown, at = dir) =>
    writeFileSync(
      join(at, "dop-check.json"),
      typeof value === "string" ? value : JSON.stringify(value),
    );

  it("is the nearest folder with a package.json, without rules", () => {
    expect(findProject(join(dir, "app/src"))).toMatchObject({
      folder: join(dir, "app"),
      rules: null,
    });
  });

  it("is the folder of the config before a nearer package.json, its rules named from there", () => {
    config({ version: VERSION, rules: ["node", "./rules.mjs", "x"] });
    expect(findProject(join(dir, "app/src"))).toMatchObject({
      folder: dir,
      rules: ["node", join(dir, "rules.mjs"), "x"],
    });
  });

  it.each([
    [{ version: "0.0.0-other" }, /names dop-check 0\.0\.0-other, installed is/],
    [{ rule: ["x"] }, /unknown keys: rule/],
    [{ rules: "node rules.mjs" }, /«rules» is a command/],
    [{ rules: [] }, /«rules» is a command/],
    [{ serve: "node serve.mjs" }, /«serve» is a command/],
    [{ rules: ["x"], serve: ["y"] }, /names «serve» in its plans/],
    ["{", /is no JSON/],
    ["[]", /holds no object/],
  ])("refuses the config %j", (value, said) => {
    config(value);
    expect(() => findProject(dir)).toThrow(said);
  });
});
