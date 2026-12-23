#!/usr/bin/env node
// Stands in for `dop-burst`: runs the command it is handed here, or as a target would, in a copy of
// the checkout whose paths are not this machine's.
//
//   FAKE_CALLS   a file that gets each call's arguments, one JSON line each
//   FAKE_ROUTE   the answer to `--dry-run`, default a run here
//   FAKE_POLICY  the answer to `--policy-show`
//   FAKE_EXIT    end with this code and run nothing
//   FAKE_LOSE    a file of the run folder that does not come home
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { env } = process;
const args = process.argv.slice(2);
if (args[0] === "--policy-show") {
  console.log(env.FAKE_POLICY ?? "{}");
  process.exit(0);
}
if (args[0] === "--dry-run") {
  console.log(
    args.includes("--local") || !env.FAKE_ROUTE
      ? JSON.stringify({ place: "local", reason: "made up" })
      : env.FAKE_ROUTE,
  );
  process.exit(0);
}
if (env.FAKE_CALLS) appendFileSync(env.FAKE_CALLS, `${JSON.stringify(args)}\n`);
const sep = args.indexOf("--");
const own = args.slice(0, sep);
const command = args.slice(sep + 1);
const valueOf = (name) =>
  own.includes(name) ? own[own.indexOf(name) + 1] : undefined;
const passed = Object.fromEntries(
  own
    .filter((_, i) => own[i - 1] === "--env")
    .map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]),
);
if (env.FAKE_EXIT) process.exit(Number(env.FAKE_EXIT));
const artifactsOut = valueOf("--artifacts-out");

if (!own.includes("--always")) {
  const r = spawnSync(command[0], command.slice(1), {
    env: {
      ...env,
      ...passed,
      ...(artifactsOut ? { DOP_BURST_ARTIFACTS: artifactsOut } : {}),
    },
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
}

const folder = artifactsOut ?? mkdtempSync(join(tmpdir(), "fake-burst-"));
const root = spawnSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).stdout.trim();
const work = mkdtempSync(join(tmpdir(), "fake-target-"));
cpSync(root, work, { recursive: true, verbatimSymlinks: true });
mkdirSync(folder, { recursive: true });
const there = Object.fromEntries(
  Object.entries(env).filter(([name]) => !/^(?:DOP_|FAKE_|CLAUDE)/.test(name)),
);
const r = spawnSync(command[0], command.slice(1), {
  cwd: work,
  env: {
    ...there,
    ...passed,
    DOP_BURST: "0",
    DOP_BURST_ARTIFACTS: folder,
    DOP_CHECK_DEDICATED_RUNNER: "1",
    DOP_CHECK_NO_STAMP: "1",
  },
  encoding: "utf8",
});
writeFileSync(join(folder, "log.txt"), `${r.stdout}${r.stderr}`);
process.stdout.write(r.stdout);
if (env.FAKE_LOSE)
  rmSync(join(folder, env.FAKE_LOSE), { recursive: true, force: true });
rmSync(work, { recursive: true, force: true });
process.exit(r.status ?? 1);
