import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BURST_RUN_ENV,
  grantWorkers,
} from "../../src/dop_check/runtime/runner/grant-workers.mjs";
import { WORKERS_ENV } from "../../src/dop_check/runtime/runner/vitest-workers.mjs";
import { GRANT_ENV } from "../../src/dop_check/runtime/runner/worker-count.mjs";

const TOOLS = join(import.meta.dirname, "../../src/dop_check/runtime/runner");
const PRINT = `console.log("grant", process.env.${GRANT_ENV}, "vitest", process.env.${WORKERS_ENV})`;
const ASKED = { need: 4, budget: 6 };
const ASKED_AS = { ...ASKED, key: "e2e:large" };

describe("the workers a run holds", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "grant-workers-"));
    mkdirSync(join(dir, "runs"));
    env = {
      PATH: process.env["PATH"],
      DOP_BURST_CACHE_DIR: dir,
      [BURST_RUN_ENV]: "run-1",
    };
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Note the workers `dop-burst` gave the run, as it does before it starts the run's command. */
  const hold = (workers: number) =>
    writeFileSync(join(dir, "runs", "run-1.json"), JSON.stringify({ workers }));

  /** Start the run body over a command that prints what reached it. */
  const body = (kind: string, extra: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [join(TOOLS, "run-burst-body.mjs")], {
      cwd: dir,
      env: {
        ...env,
        ...extra,
        DOP_CHECK_SPEC: JSON.stringify({
          ...ASKED,
          kind,
          adapter: null,
          expect: [kind === "e2e" ? "e2e" : "vitest"],
          cwd: dir,
          sizeKey: `${kind}:small`,
          command: process.execPath,
          args: ["-e", PRINT],
        }),
      },
      encoding: "utf8",
    });

  it("hands a run's Vitest and its e2e the workers it holds, not the ones it asked for", () => {
    hold(2);
    const related = body("related");
    expect(related.stdout, related.stderr).toBe("grant 2 vitest 2\n");
    expect(related.stderr).toContain(
      "vitest: 2 workers (policy: related:small, 2 of 6; ",
    );
    expect(body("e2e").stdout).toBe("grant 2 vitest undefined\n");
  });

  it("sizes the framework it starts itself, and no other", () => {
    hold(3);
    const sized = (adapter: string) =>
      grantWorkers(env, ASKED_AS, { adapter, counted: ["vitest", "e2e"] });
    expect(sized("playwright").env).toEqual({
      [GRANT_ENV]: "3",
      DOP_CHECK_PLAYWRIGHT_WORKERS: "3",
    });
    expect(sized("playwright").line).toMatch(
      /^playwright: 3 workers \(policy: e2e:large, 3 of 6; /,
    );
    expect(sized("vitest").env).toEqual({
      [GRANT_ENV]: "3",
      [WORKERS_ENV]: "3",
    });
  });

  it("gives a run that holds none the grant around it, else the workers it asked for", () => {
    hold(0);
    expect(body("related").stdout).toBe("grant 4 vitest 4\n");
    expect(body("related", { [GRANT_ENV]: "3" }).stdout).toBe(
      "grant 3 vitest 3\n",
    );
  });

  it("gives the local part of a split run the workers it holds, its count on its log when it runs Vitest", () => {
    hold(2);
    const log = join(dir, "local.txt");
    const part = (expected: string) => {
      const run = spawnSync(
        process.execPath,
        [
          join(TOOLS, "run-burst-progress.mjs"),
          ...["--log", log, "--expect", expected],
          ...["--grant", JSON.stringify({ ...ASKED, key: "full:large" })],
          ...["--", process.execPath, "-e", PRINT],
        ],
        { cwd: dir, env, encoding: "utf8" },
      );
      expect(run.status, run.stderr).toBe(0);
      const text = readFileSync(log, "utf8");
      rmSync(log);
      return text;
    };
    expect(part("vitest,e2e")).toMatch(
      /^vitest: 2 workers \(policy: full:large, 2 of 6; .*\)\ngrant 2 vitest 2\n$/,
    );
    expect(part("e2e")).toBe("grant 2 vitest undefined\n");
  });
});
