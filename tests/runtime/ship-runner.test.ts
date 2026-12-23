import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shipRunner } from "../../src/dop_check/runtime/caller/ship-runner.mjs";
import { RUNTIME } from "./support/made-up-project.ts";

const importsOf = (folder: string) =>
  readdirSync(join(RUNTIME, folder))
    .filter((name) => name.endsWith(".mjs"))
    .flatMap((name) =>
      [
        ...readFileSync(join(RUNTIME, folder, name), "utf8").matchAll(
          /^(?:import|export)\s[^;]*?from "([^"]+)"|^import "([^"]+)"/gm,
        ),
      ].map((m) => `${name} → ${String(m[1] ?? m[2])}`),
    );

describe("the runner's files", () => {
  it("fit one argument of a command, which holds 128 KiB", () => {
    expect(shipRunner().env.length).toBeLessThan(128 * 1024);
  });

  it("import Node and each other alone, since nothing else reaches a target", () => {
    expect(
      importsOf("runner").filter(
        (line) => !/ → (?:node:|\.\/[\w-]+\.mjs$)/.test(line),
      ),
    ).toEqual([]);
    expect(importsOf("runner").length).toBeGreaterThan(50);
  });
});
