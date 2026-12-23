import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  RUNNER_TIMEOUT_ENV,
  VITEST_WORKERS,
  WORKERS_ENV,
  runnerRecord,
  vitestWorkers,
} from "../../src/dop_check/runtime/runner/vitest-workers.mjs";

const WRAPPER = join(
  import.meta.dirname,
  "../../src/dop_check/runtime/runner",
  "run-with-meta.mjs",
);
const GIB = 1024 ** 3;
const { perWorkerBytes: VITEST_PER_WORKER_BYTES } = VITEST_WORKERS;
const gb = (bytes: number) => (bytes / GIB).toFixed(1);
const PER = gb(VITEST_PER_WORKER_BYTES);
const DEDICATED = { DOP_CHECK_DEDICATED_RUNNER: "1" };

describe("the Vitest worker count", () => {
  it("gives a dedicated runner a worker per cpu, capped by its free memory, and says which held", () => {
    const cpus = 8;
    const plenty = cpus * VITEST_PER_WORKER_BYTES + GIB;
    expect(vitestWorkers({ env: DEDICATED, cpus, freeBytes: plenty })).toEqual({
      count: String(cpus),
      line: `vitest: ${String(cpus)} workers (${String(cpus)} cpus, ${gb(plenty)} GB free at ${PER} GB per worker)`,
    });
    const tight = (cpus - 2) * VITEST_PER_WORKER_BYTES + GIB / 2;
    expect(vitestWorkers({ env: DEDICATED, cpus, freeBytes: tight })).toEqual({
      count: String(cpus - 2),
      line: `vitest: ${String(cpus - 2)} workers (${String(cpus)} cpus, ${gb(tight)} GB free at ${PER} GB per worker: capped by memory)`,
    });
    expect(vitestWorkers({ env: DEDICATED, cpus, freeBytes: GIB }).count).toBe(
      "1",
    );
  });

  it("keeps a run here at the workers its grant holds, a count set by hand winning, and names which", () => {
    const cpus = 8;
    const free = 18.2 * GIB;
    const machine = `${String(cpus)} cpus, ${gb(free)} GB free`;
    const grant = { units: 3, key: "verify:large", budget: 7 };
    expect(vitestWorkers({ env: {}, grant, cpus, freeBytes: free })).toEqual({
      count: "3",
      line: `vitest: 3 workers (policy: verify:large, 3 of 7; ${machine})`,
    });
    expect(
      vitestWorkers({
        env: {},
        grant: {
          units: 1,
          key: "test:small",
          budget: 7,
          fallback: "default profile, policy unusable",
        },
        cpus,
        freeBytes: free,
      }),
    ).toEqual({
      count: "1",
      line: `vitest: 1 worker (policy: test:small, 1 of 7 (default profile, policy unusable); ${machine})`,
    });
    for (const env of [
      { [WORKERS_ENV]: "6" },
      { ...DEDICATED, [WORKERS_ENV]: "6" },
    ])
      expect(vitestWorkers({ env, grant, cpus, freeBytes: free })).toEqual({
        count: "6",
        line: `vitest: 6 workers (set by hand; ${machine})`,
      });
  });

  it("records the machine, the count and on RWX the task's timeout", () => {
    const cpus = 8;
    const record = runnerRecord({
      env: { [WORKERS_ENV]: "6", [RUNNER_TIMEOUT_ENV]: "34m" },
      cpus,
      totalBytes: 32 * GIB,
    });
    expect(record).toEqual({
      cpus,
      memory_gb: 32,
      timeout_min: 34,
      vitest_workers: 6,
    });
    expect(
      runnerRecord({
        env: { [WORKERS_ENV]: "80%" },
        cpus,
        totalBytes: 32 * GIB,
      }),
    ).toEqual({ cpus, memory_gb: 32, vitest_workers: null });
  });
});

describe("the run wrapper on a dedicated runner", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vitest-workers-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Run the wrapper over a body that prints the count it got. */
  function wrap(env: NodeJS.ProcessEnv, flags: string[] = []) {
    const r = spawnSync(
      process.execPath,
      [
        WRAPPER,
        "--dir",
        dir,
        "--kind",
        "verify",
        ...flags,
        "--",
        process.execPath,
        "-e",
        `console.log("body got " + process.env.${WORKERS_ENV})`,
      ],
      {
        encoding: "utf8",
        env: { PATH: process.env["PATH"], ...env },
        // The wrapper resolves the Vitest config of its cwd for run.json: the repo's takes it
        // 6-8 s under load, past the test's timeout, and these tests read no config.
        cwd: dir,
      },
    );
    const json = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    return { out: r.stdout, runner: json.runner };
  }

  it("decides the count once, says it once, hands it to the body and records it with the runner", () => {
    const { out, runner } = wrap({ ...DEDICATED, [RUNNER_TIMEOUT_ENV]: "34m" });
    const lines = out.split("\n").filter((l) => l.startsWith("vitest: "));
    expect(lines).toHaveLength(1);
    const count = /^vitest: (\d+) workers? \(/.exec(lines[0] ?? "")?.[1];
    expect(out).toContain(`body got ${String(count)}\n`);
    expect(runner).toEqual({
      cpus: availableParallelism(),
      memory_gb: Math.round(totalmem() / GIB),
      timeout_min: 34,
      vitest_workers: Number(count),
    });
  });

  it("sizes the framework it is told of", () => {
    const { out } = wrap(DEDICATED, ["--adapter", "playwright"]);
    expect(out).toMatch(/^playwright: \d+ workers? \(/m);
    expect(out).not.toContain("vitest: ");
    expect(out).toContain("body got undefined");
  });

  it("leaves the count its caller set alone and says nothing more, recording the machine", () => {
    const { out, runner } = wrap({ [WORKERS_ENV]: "4" });
    expect(out).not.toContain("vitest: ");
    expect(out).toContain("body got 4\n");
    expect(runner).toEqual({
      cpus: availableParallelism(),
      memory_gb: Math.round(totalmem() / GIB),
      vitest_workers: 4,
    });
  });
});
