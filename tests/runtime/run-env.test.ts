import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectEnv } from "../../src/dop_check/runtime/runner/run-env.mjs";

const repo = join(import.meta.dirname, "..", "..");

describe("a run's Vitest block", () => {
  it("holds the values of the root config, with the caller's flag over them", async () => {
    const env = await collectEnv({
      runner: "vitest",
      cwd: repo,
      args: ["--maxWorkers", "2"],
    });
    expect(env["vitest"]).toMatchObject({
      pool: "forks",
      max_workers: 2,
      file_parallelism: true,
      isolate: true,
      environment: "node",
      test_timeout_ms: 30_000,
    });
  });

  it.each(["vitest", "playwright"] as const)(
    "is empty and stops no run where the project has no %s, or a config that throws",
    async (runner) => {
      const dir = mkdtempSync(join(tmpdir(), "run-env-"));
      try {
        expect(
          (await collectEnv({ runner, cwd: dir, args: [] }))["tool_version"],
        ).toBeNull();
        writeFileSync(
          join(dir, `${runner}.config.mjs`),
          "throw new Error('no');",
        );
        if (runner === "vitest")
          symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"));
        const env = await collectEnv({ runner, cwd: dir, args: [] });
        expect(env[runner]).toMatchObject(
          runner === "vitest" ? { pool: null } : { workers_config: null },
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
