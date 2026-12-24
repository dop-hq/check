#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  HERE,
  TIMES_ENV,
  keepTimes,
  unpackTimes,
  usualOn,
} from "./file-times.mjs";
import { RUNNER_DIR } from "./runner-dir.mjs";
import {
  HERE_TICK_MS,
  KEPT_FILE,
  REMOTE_TICK_MS,
  runCarried,
  startBurstProgress,
} from "./burst-progress.mjs";
import { grantWorkers } from "./grant-workers.mjs";

/**
 * Run one part of a call and report how far it is to the `dop-burst` run around it
 * (`burst-progress.mjs`):
 *
 *     node run-burst-progress.mjs [--past <json>] [--expect <parts>] [--keep <folder>] [--log <file>] [--grant <json>] -- <command> [args…]
 *
 * `--past` is the yardstick, `--expect` (comma-separated) the parts it will count, `--keep` (a remote runner) leaves what the run found out in that folder
 * for the next one; without it the files' times go into this machine's memory (`file-times.mjs`), `--log` appends the output to a file as well.
 * `--grant` (a part that runs here) is what the run asked `dop-burst` for: the command then gets the
 * workers it holds (`grant-workers.mjs`). The exit code is the command's own.
 */

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const own = argv.slice(0, Math.max(0, sep));
const [command, ...args] = sep === -1 ? [] : argv.slice(sep + 1);
const flag = (/** @type {string} */ name) => {
  const i = own.indexOf(name);
  return i === -1 ? null : (own[i + 1] ?? null);
};
if (!command) {
  process.stderr.write(
    "usage: run-burst-progress.mjs [--past <json>] [--expect <parts>] [--keep <folder>] [--log <file>] [--grant <json>] -- <command…>\n",
  );
  process.exit(64);
}

const keep = flag("--keep");
const log = flag("--log");
const expected = flag("--expect")?.split(",") ?? [];
const asked = JSON.parse(flag("--grant") ?? "null");
const granted = asked
  ? grantWorkers(process.env, asked, { adapter: null, counted: expected })
  : null;
if (granted?.line) {
  process.stderr.write(granted.line);
  if (log) appendFileSync(log, granted.line);
}
const progress = startBurstProgress({
  write: (line) => process.stdout.write(line),
  past: JSON.parse(flag("--past") ?? "null"),
  usual: keep
    ? unpackTimes(process.env[TIMES_ENV])
    : usualOn(process.env, HERE),
  expect: expected,
  tickMs: keep ? REMOTE_TICK_MS : HERE_TICK_MS,
});
const code = await runCarried(command, args, {
  env: {
    ...process.env,
    ...granted?.env,
    ...RUNNER_DIR,
    DOP_CHECK_PROGRESS_FILE: progress.file,
  },
  feed: progress.feed,
  log,
});
const kept = progress.stop(code);
if (keep && kept) {
  try {
    writeFileSync(join(keep, KEPT_FILE), JSON.stringify(kept));
  } catch {
    // the yardstick is a convenience
  }
} else keepTimes(process.env, HERE, kept?.ran);
process.exit(code);
