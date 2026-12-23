#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { cpus, release } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { ADAPTERS, adapterOf } from "./adapters.mjs";
import { attempt, attemptLater, out, read } from "./env-probes.mjs";

/**
 * What a run's record says of the tool, the machine and the checkout. Everything here is best effort:
 * a value that cannot be found is `null`, and nothing throws.
 */

/** What the adapters tell a record. @returns {import("./adapters.mjs").RecordBlock[]} One block each */
const records = () =>
  Object.values(ADAPTERS).flatMap(({ record }) => record ?? []);

/**
 * Every configuration flag of a command line, with its value where it takes
 * one, in call order: `["--workers 4", "--headed"]`.
 *
 * @param {string[]} args - The arguments of the call
 * @returns {string[]} The flags, selection flags (`-g`) left out
 */
function cliOverrides(args) {
  const valueFlags = records().flatMap((r) => r.valueFlags);
  // Selection flags are no configuration: they are in `filter` and `specs` already.
  const selectionFlags = records().flatMap((r) => r.selectionFlags);
  /** @type {string[]} */
  const found = [];
  for (let i = 0; i < args.length; i += 1) {
    const [flag = "", inline] = (args[i] ?? "").split(/=(.*)/s);
    if (!flag.startsWith("-")) continue;
    if (selectionFlags.includes(flag)) {
      if (inline === undefined) i += 1;
      continue;
    }
    const value =
      inline ?? (valueFlags.includes(flag) ? (args[(i += 1)] ?? null) : null);
    found.push(value === null ? flag : `${flag} ${value}`);
  }
  return found;
}

/**
 * Version of an installed package, found by walking up from `cwd`.
 *
 * @param {string} cwd - Where to start
 * @param {string} pkg - Package name
 * @returns {string | null} Its version
 */
function packageVersion(cwd, pkg) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const text = read(join(dir, "node_modules", pkg, "package.json"));
    if (text) return attempt(() => JSON.parse(text).version);
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The host this run measures on: CPU, memory, cgroup limits, WSL settings,
 * the filesystem of the worktree.
 *
 * @param {string} cwd - The worktree
 * @returns {Record<string, unknown>} The `env.host` block
 */
function hostBlock(cwd) {
  const meminfo = read("/proc/meminfo") ?? "";
  const kb = (/** @type {string} */ key) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(meminfo);
    return m ? Math.floor(Number(m[1]) / 1024) : null;
  };
  const isWsl = /microsoft/i.test(read("/proc/version") ?? "");
  const osRelease = read("/etc/os-release") ?? "";
  const df = (out("df", ["-P", "-T", "-m", cwd]) ?? "")
    .split("\n")[1]
    ?.split(/\s+/);
  const trim = (/** @type {string | null} */ s) => s?.trim() ?? null;
  return {
    nproc: attempt(() => cpus().length),
    cpu_model: trim(
      /^model name\s*:\s*(.+)$/m.exec(read("/proc/cpuinfo") ?? "")?.[1] ?? null,
    ),
    mem_total_mb: kb("MemTotal"),
    swap_total_mb: kb("SwapTotal"),
    cgroup_cpu_max: trim(read("/sys/fs/cgroup/cpu.max")),
    cgroup_mem_max: trim(read("/sys/fs/cgroup/memory.max")),
    wsl: {
      is_wsl: isWsl,
      kernel: attempt(() => release()),
      distro: /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease)?.[1] ?? null,
      wslconfig: isWsl ? wslConfig() : null,
    },
    disk_free_mb: df ? Number(df[4]) || null : null,
    worktree_fs: df?.[1] ?? null,
  };
}

/**
 * The `[wsl2]` memory, processors and swap of the Windows user's .wslconfig.
 *
 * @returns {{ memory: string | null, processors: string | null,
 *   swap: string | null } | null} Null without a readable file
 */
function wslConfig() {
  const users = attempt(() => readdirSync("/mnt/c/Users")) ?? [];
  for (const user of users) {
    if (["Public", "Default", "Default User", "All Users"].includes(user))
      continue;
    const text = read(`/mnt/c/Users/${user}/.wslconfig`);
    if (text === null) continue;
    const section =
      /\[wsl2\]([\s\S]*?)(?=^\[|(?![\s\S]))/im.exec(text)?.[1] ?? "";
    const get = (/** @type {string} */ key) =>
      new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`, "im").exec(section)?.[1] ??
      null;
    return {
      memory: get("memory"),
      processors: get("processors"),
      swap: get("swap"),
    };
  }
  return null;
}

/**
 * Collect the `env` block of run.json: tool and runtime versions, the
 * resolved runner configuration, CLI overrides, relevant env vars, the host
 * and the git state. Called once at run start.
 *
 * @param {{ runner: string, cwd: string, args: string[],
 *   repoCwd?: string }} options - `runner`: the adapter it describes; `cwd`: where the runner's config
 *   lives; `args`: the arguments the runner was called with; `repoCwd`: the
 *   worktree for git and disk (defaults to `cwd`)
 * @returns {Promise<Record<string, unknown>>} The block; every leaf may be null
 */
export async function collectEnv(options) {
  const { runner, cwd, args } = options;
  const repo = options.repoCwd ?? cwd;
  const overrides = cliOverrides(args);
  const porcelain = out("git", ["status", "--porcelain"], repo);
  const own = adapterOf(runner).record;
  /** @type {Record<string, unknown>} */
  const blocks = {};
  for (const [id, { record }] of Object.entries(ADAPTERS))
    if (record)
      blocks[id] =
        record === own
          ? await attemptLater(() => record.read(cwd, overrides))
          : null;
  return {
    runner,
    tool_version: own ? packageVersion(cwd, own.package) : null,
    node_version: process.version,
    pnpm_version: out("pnpm", ["-v"], repo),
    ...blocks,
    cli_overrides: overrides,
    env_vars: Object.fromEntries(
      ["CI", "NODE_OPTIONS", ...records().flatMap((r) => r.envVars)].map(
        (k) => [k, process.env[k] ?? null],
      ),
    ),
    host: hostBlock(repo),
    git: {
      dirty: porcelain === null ? null : porcelain.length > 0,
      dirty_files:
        porcelain === null
          ? null
          : porcelain.split("\n").filter(Boolean).length,
    },
  };
}
