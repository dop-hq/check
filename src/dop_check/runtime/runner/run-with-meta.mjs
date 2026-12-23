#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { availableParallelism, freemem, totalmem } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { collectEnv } from "./run-env.mjs";
import { startRunMeta } from "./run-meta.mjs";
import { readNotes, readScope, runResult } from "./run-result.mjs";
import { dedicatedRunner } from "./machine-switches.mjs";
import { WORKERS_ENV, runnerRecord, vitestWorkers } from "./vitest-workers.mjs";

/**
 * Run any command inside a run folder and leave `run.json` and `load.tsv`
 * there, however it ends (exit, Ctrl-C, kill) — the wrapper for a body
 * that leaves no record of its own.
 *
 *     node run-with-meta.mjs --dir <run folder> [--kind verify]
 *       [--task <id>] [--commit-run] -- <command> [args…]
 *
 * `--commit-run` says the command tests a commit in a checkout beside the repo.
 * The command inherits stdio and gets `DOP_CHECK_RUN_DIR=<run folder>`, where
 * the tests write their JSON report as `results.json`.
 * On a dedicated runner with no worker count set, it
 * decides the Vitest count, says it once and hands it on; `run.json` records
 * the machine as `runner`.
 * The wrapper exits with the command's own code (130 on Ctrl-C/kill) and
 * never turns a green command red. A wait inside the command is not seen, so `phases_ms` stays null for everything but `tests`.
 */

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const own = sep === -1 ? argv : argv.slice(0, sep);
const command = sep === -1 ? [] : argv.slice(sep + 1);
const flag = (/** @type {string} */ name) => {
  const i = own.indexOf(name);
  return i === -1 ? null : (own[i + 1] ?? null);
};
const runDir = flag("--dir");
if (!runDir || command.length === 0) {
  process.stderr.write(
    "usage: run-with-meta.mjs --dir <run folder> [--kind k] [--task id] [--commit-run] -- <command…>\n",
  );
  process.exit(2);
}
mkdirSync(runDir, { recursive: true });

const kind = flag("--kind") ?? "verify";
/** @type {NodeJS.ProcessEnv} */
const childEnv = { ...process.env, DOP_CHECK_RUN_DIR: runDir };
if (kind !== "checks" && dedicatedRunner() && !process.env[WORKERS_ENV]) {
  const workers = vitestWorkers({
    env: process.env,
    cpus: availableParallelism(),
    freeBytes: freemem(),
  });
  childEnv[WORKERS_ENV] = workers.count;
  process.stdout.write(`${workers.line}\n`);
}

let aborted = false;

/**
 * Read the Vitest JSON report the command left, if any.
 *
 * @returns {{ total: number } | null} Tests the run selected, null without a report
 */
function readReport() {
  try {
    const report = JSON.parse(
      readFileSync(join(runDir ?? "", "results.json"), "utf8"),
    );
    return typeof report.numTotalTests === "number"
      ? { total: report.numTotalTests }
      : null;
  } catch {
    return null;
  }
}

startRunMeta({
  env: await collectEnv({
    runner: "vitest",
    cwd: process.cwd(),
    args: command.slice(1),
  }),
  runDir,
  kind,
  command: command.join(" "),
  filter: null,
  specs: [],
  workers: childEnv[WORKERS_ENV] || "80%",
  cwd: process.cwd(),
  unmeasured: ["lock_wait", "setup", "webserver_start", "teardown"],
  finalize: (code) => {
    const report = readReport();
    let outcome = code === 0 ? "passed" : "failed";
    if (aborted) outcome = "aborted";
    else if (report?.total === 0) outcome = "no_tests";
    const scope = readScope(runDir);
    const notes = readNotes(runDir);
    return {
      ...(notes.parts.length > 0 || notes.stamp
        ? runResult({
            place: { at: "here" },
            parts: notes.parts.map((p) => ({ ...p, where: "here" })),
            ...(notes.stamp ? { stamp: notes.stamp } : {}),
          })
        : {}),
      ...(scope
        ? {
            scope: {
              ...scope,
              commit: own.includes("--commit-run"),
            },
          }
        : {}),
      runner: runnerRecord({
        env: childEnv,
        cpus: availableParallelism(),
        totalBytes: totalmem(),
      }),
      intent: "unknown",
      expect_red: [],
      task: flag("--task"),
      intent_check: { unexpected_green: [], unexpected_red: [] },
      outcome,
      tests_found: report?.total ?? null,
      results_written: report !== null,
      artifacts_only: false,
    };
  },
}).phase("tests");

const child = spawn(/** @type {string} */ (command[0]), command.slice(1), {
  stdio: "inherit",
  env: childEnv,
});
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  process.on(signal, () => {
    aborted = true;
    child.kill(signal);
  });
}
child.on("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  process.exit(aborted ? 130 : (code ?? (signal ? 128 : 1)));
});
