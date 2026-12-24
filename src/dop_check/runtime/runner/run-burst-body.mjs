#!/usr/bin/env node
/**
 * The one body of a call, started by `dop-burst` or directly (`run-direct.mjs`):
 * - When executed on the caller's checkout, runs the local body with the workers it was granted,
 *   the isolated retry of a framework's reds, and `run-with-meta.mjs` into `DOP_CHECK_RUN_DIR`.
 * - When executed inside a remote/isolated workspace (either directly or after a waiting local
 *   run is pushed mid-wait to remote), stages the patched index, records `tree.txt`, disables
 *   stamping (`DOP_CHECK_NO_STAMP=1`), and writes `run.json`, `log.txt`, and `flaky-ledger.jsonl`
 *   into `$DOP_BURST_ARTIFACTS`.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import { adapterOf, frameworkOf } from "./adapters.mjs";
import {
  BODY_AT_FILE,
  HERE_TICK_MS,
  KEPT_FILE,
  REMOTE_TICK_MS,
  runCarried,
  startBurstProgress,
} from "./burst-progress.mjs";
import {
  HERE,
  TIMES_ENV,
  keepTimes,
  unpackTimes,
  usualOn,
} from "./file-times.mjs";
import { LANES_ENV } from "./file-feed.mjs";
import { carriedWorkers, grantWorkers } from "./grant-workers.mjs";
import { unpackText } from "./pack-argument.mjs";
import { runRetried, shaOf } from "./retry.mjs";
import { saveHistory } from "./run-progress.mjs";
import { RUN_LEDGER_FILE, TREE_FILE } from "./remote-result.mjs";
import { settleRecord } from "./run-result.mjs";
import { OUTPUT_TEED_ENV } from "./output-teed.mjs";
import { SLOT_HELD_ENV } from "./run-limits.mjs";
import { RUNNER_DIR } from "./runner-dir.mjs";
import { runServed } from "./serve-tests.mjs";
import { startChild } from "./start-child.mjs";
import { RUNNER_HIDDEN } from "./worktree-tree.mjs";

function safeReal(/** @type {string} */ p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function writeTreeFile(/** @type {string} */ root, /** @type {string} */ dir) {
  try {
    execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
    const tmpIndex = join(dir, ".tree-index");
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    execFileSync("git", ["add", "-A", "--", ".", `:!${RUNNER_HIDDEN}`], {
      cwd: root,
      env,
      stdio: "ignore",
    });
    const tree = execFileSync("git", ["write-tree"], {
      cwd: root,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    // In place of the target's own note: it wrote the tree when it unpacked the checkout.
    writeFileSync(join(dir, TREE_FILE), tree);
  } catch {
    // Non-git or unreadable tree: settleRemote reports the mismatch.
  }
}

const raw = process.env["DOP_CHECK_SPEC"];
if (!raw) {
  process.stderr.write("run-burst-body: missing DOP_CHECK_SPEC\n");
  process.exit(64);
}
const spec = JSON.parse(unpackText(raw));
const here = safeReal(process.cwd());
const originCwd = safeReal(String(spec.cwd || here));
const isRemote =
  process.env["DOP_CHECK_DEDICATED_RUNNER"] === "1" ||
  (Boolean(process.env["DOP_BURST_ARTIFACTS"]) && here !== originCwd);

const runDir = isRemote
  ? process.env["DOP_BURST_ARTIFACTS"] || String(spec.folder || "")
  : String(spec.folder || process.env["DOP_BURST_ARTIFACTS"] || "");
if (runDir) mkdirSync(runDir, { recursive: true });
const runLog = runDir ? join(runDir, "log.txt") : "";
// On a runner dop-burst writes the output to the run folder's log.txt itself.
const log = runLog && spec.digest && !isRemote ? runLog : undefined;

const env = /** @type {NodeJS.ProcessEnv} */ ({
  ...process.env,
  ...RUNNER_DIR,
  [SLOT_HELD_ENV]: "1",
  ...(runDir ? { DOP_CHECK_RUN_DIR: runDir } : {}),
  ...(isRemote
    ? {
        DOP_CHECK_NO_STAMP: "1",
        DOP_BURST: "0",
        [OUTPUT_TEED_ENV]: runLog,
        DOP_CHECK_FLAKY_LEDGER: runDir
          ? join(runDir, RUN_LEDGER_FILE)
          : process.env["DOP_CHECK_FLAKY_LEDGER"],
      }
    : {}),
});

if (isRemote && runDir) {
  writeTreeFile(process.cwd(), runDir);
} else if (runDir) {
  writeFileSync(join(runDir, BODY_AT_FILE), String(Date.now()));
}

const kind = String(spec.kind || "test");
if (!isRemote) {
  const granted = grantWorkers(
    env,
    {
      need: Number(spec.need || 1),
      key: String(spec.sizeKey || kind),
      budget: Number(spec.budget || 5),
      ...(spec.fallback ? { fallback: String(spec.fallback) } : {}),
    },
    { adapter: spec.adapter ?? null, counted: spec.expect ?? [] },
  );
  Object.assign(env, granted.env);
  if (log) appendFileSync(log, granted.line);
  else process.stderr.write(granted.line);
} else if (spec.serve) {
  // The server is told the count, so it is known before the record's wrapper starts.
  const carried = carriedWorkers(env, spec.adapter ?? null);
  Object.assign(env, carried.env);
  process.stdout.write(carried.line);
}

const cmdArgs = /** @type {string[]} */ (spec.args || []);
// A pushed run starts in the target's workspace root: it goes to the folder the caller was in.
const originRoot = safeReal(String(spec.root || originCwd));
const targetCwd = isRemote
  ? join(process.cwd(), relative(originRoot, originCwd))
  : originCwd;
const command = isRemote
  ? process.execPath
  : String(spec.command || process.execPath);
const args = isRemote
  ? cmdArgs.map((a) =>
      String(a).startsWith(`${originRoot}/`)
        ? relative(originCwd, String(a)) || "."
        : String(a),
    )
  : cmdArgs;
const framework = frameworkOf(spec.adapter ?? null);
const configured = Boolean(spec.configured);
const body = framework
  ? framework.command(args, { configured, counted: Boolean(spec.counts) })
  : args;

const needsMeta = Boolean(runDir) && Boolean(spec.wrap);
const wrappedCommand = needsMeta ? process.execPath : command;
/** The arguments of a run's command. @param {string[]} [more] - Flags of the wrapper @returns {string[]} */
const wrappedArgs = (more = []) =>
  needsMeta
    ? [
        join(import.meta.dirname, "run-with-meta.mjs"),
        ...more,
        "--dir",
        runDir,
        "--kind",
        kind,
        ...(spec.adapter ? ["--adapter", String(spec.adapter)] : []),
        ...(spec.commitRun ? ["--commit-run"] : []),
        "--",
        command,
        ...body,
      ]
    : body;

const progress = spec.counts
  ? startBurstProgress({
      write: (line) => process.stdout.write(line),
      past: (isRemote ? spec.remotePast : spec.past) ?? null,
      usual: isRemote
        ? unpackTimes(process.env[TIMES_ENV])
        : usualOn(env, HERE),
      log: log ?? null,
      expect: spec.expect ?? [],
      tickMs: isRemote ? REMOTE_TICK_MS : HERE_TICK_MS,
    })
  : null;
if (progress) {
  env["DOP_CHECK_PROGRESS_FILE"] = progress.file;
  env[LANES_ENV] = JSON.stringify(spec.lanes ?? {});
}

/**
 * Run one command of the body, its output in the log or, counted, on this process's own streams.
 *
 * @param {string} bin - Executable
 * @param {string[]} binArgs - Arguments
 * @param {NodeJS.ProcessEnv} childEnv - Environment
 * @returns {Promise<number>} Exit code
 */
function start(bin, binArgs, childEnv) {
  const call = { cwd: targetCwd, env: childEnv };
  if (log || !progress)
    return startChild({
      command: bin,
      args: binArgs,
      ...call,
      ...(log ? { log } : {}),
      name: "run-burst-body",
    });
  return runCarried(bin, binArgs, { ...call, feed: progress.feed });
}

let code;
if (framework) {
  const write = (/** @type {string} */ text) => {
    if (log) appendFileSync(log, text);
    else process.stderr.write(text);
  };
  code = await runServed(
    {
      serve: spec.serve,
      cwd: targetCwd,
      env,
      workersEnv: adapterOf(spec.adapter).workers?.env,
      runDir,
      write,
    },
    (served) =>
      runRetried({
        framework,
        start: (more) =>
          start(wrappedCommand, wrappedArgs(), { ...served, ...more }),
        retry: (unit, aloneEnv) =>
          start(
            process.execPath,
            framework.alone(args, unit.select, { configured }),
            aloneEnv,
          ),
        env: served,
        progressFile: progress?.file,
        intent: spec.intent ?? null,
        sha: shaOf(targetCwd),
        runDir,
        write,
      }),
    async () => {
      if (needsMeta)
        await start(wrappedCommand, wrappedArgs(["--not-started"]), env);
    },
  );
  if (runDir) settleRecord(runDir, code);
} else {
  code = await start(wrappedCommand, wrappedArgs(), env);
}

const kept = progress?.stop(code);
if (kept && !isRemote) {
  keepTimes(env, HERE, kept.ran);
  if (kept.green)
    saveHistory(
      env,
      String(spec.historyKey || kind),
      kept.wallMs,
      kept.snapshot,
      kept.spans,
    );
} else if (kept && runDir) {
  try {
    writeFileSync(join(runDir, KEPT_FILE), JSON.stringify(kept));
  } catch {
    // the yardstick is a convenience
  }
}

process.exit(code);
