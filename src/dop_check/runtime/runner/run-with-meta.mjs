#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { availableParallelism, freemem, totalmem } from "node:os";
import process from "node:process";
import { DESCRIBED, sizedBy } from "./adapters.mjs";
import { collectEnv } from "./run-env.mjs";
import { startRunMeta } from "./run-meta.mjs";
import {
  countsOf,
  intentFields,
  readNotes,
  readScope,
  runResult,
} from "./run-result.mjs";
import { dedicatedRunner } from "./machine-switches.mjs";
import { runnerRecord } from "./vitest-workers.mjs";
import { workerCount } from "./worker-count.mjs";

/**
 * Run any command inside a run folder and leave `run.json` and `load.tsv`
 * there, however it ends (exit, Ctrl-C, kill) — the wrapper for a body
 * that leaves no record of its own.
 *
 *     node run-with-meta.mjs --dir <run folder> [--kind verify]
 *       [--task <id>] [--adapter <name>] [--commit-run] [--not-started] -- <command> [args…]
 *
 * `--adapter` names the framework the command is, whose configuration the record then describes.
 * `--commit-run` says the command tests a commit in a checkout beside the repo.
 * `--not-started` leaves the record of a command that could not be started, and starts nothing.
 * The command inherits stdio and gets `DOP_CHECK_RUN_DIR=<run folder>`, where
 * the tests write their JSON report as `results.json`.
 * On a dedicated runner with no worker count set, it
 * decides the framework's count, says it once and hands it on; `run.json` records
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
    "usage: run-with-meta.mjs --dir <run folder> [--kind k] [--task id] [--adapter name] [--commit-run] [--not-started] -- <command…>\n",
  );
  process.exit(2);
}
mkdirSync(runDir, { recursive: true });

const kind = flag("--kind") ?? "verify";
/** @type {NodeJS.ProcessEnv} */
const childEnv = { ...process.env, DOP_CHECK_RUN_DIR: runDir };
const sized = sizedBy(flag("--adapter"));
if (kind !== "checks" && dedicatedRunner())
  for (const { name, workers } of sized) {
    if (process.env[workers.env]) continue;
    const { count, line } = workerCount(name, workers, {
      env: process.env,
      cpus: availableParallelism(),
      freeBytes: freemem(),
    });
    childEnv[workers.env] = count;
    process.stdout.write(`${line}\n`);
  }

let aborted = false;

startRunMeta({
  env: await collectEnv({
    runner: flag("--adapter") ?? DESCRIBED,
    cwd: process.cwd(),
    args: command.slice(1),
  }),
  runDir,
  kind,
  command: command.join(" "),
  filter: null,
  specs: [],
  workers:
    sized.map(({ workers }) => childEnv[workers.env]).find(Boolean) ?? null,
  cwd: process.cwd(),
  unmeasured: ["lock_wait", "setup", "webserver_start", "teardown"],
  finalize: (code) => {
    const report = countsOf(runDir);
    let outcome = code === 0 ? "passed" : "failed";
    if (aborted) outcome = "aborted";
    else if (report?.total === 0) outcome = "no_tests";
    const scope = readScope(runDir);
    const notes = readNotes(runDir);
    if (notes.error) outcome = "error";
    return {
      ...(notes.error ? { error: notes.error } : {}),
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
      ...intentFields(notes.intent),
      task: flag("--task"),
      outcome,
      tests_found: report?.total ?? null,
      results_written: report !== null,
      artifacts_only: false,
    };
  },
}).phase("tests");
if (own.includes("--not-started")) process.exit(1);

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
