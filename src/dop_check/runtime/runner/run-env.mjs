#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, release } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

/**
 * Everything here is best effort: a value that cannot be found is `null`, and
 * nothing throws. `collectEnv` is the one entry point; the rest are exported
 * for tests and for callers that reconcile the block after the run.
 */

/** Flags whose next argument is their value (otherwise the flag stands alone). */
const VALUE_FLAGS = new Set([
  "-j",
  "--workers",
  "--retries",
  "--timeout",
  "--project",
  "--repeat-each",
  "--max-failures",
  "--shard",
  "--global-timeout",
  "--trace",
  "--pool",
  "--maxWorkers",
  "--max-workers",
  "--minWorkers",
  "--testTimeout",
  "--environment",
  "-c",
  "--config",
  "--reporter",
]);
/** Selection flags, not configuration: they are in `filter`/`specs` already. */
const SELECTION_FLAGS = new Set(["-g", "--grep", "--grep-invert"]);

const ENV_VARS = [
  "CI",
  "PWDEBUG",
  "VITEST_MAX_THREADS",
  "NODE_OPTIONS",
  "DOP_CHECK_VITEST_MAX_WORKERS",
];

/**
 * Run `fn`, returning null instead of throwing.
 *
 * @template T
 * @param {() => T} fn - Probe
 * @returns {T | null} Its result, null on any error or undefined
 */
function attempt(fn) {
  try {
    return fn() ?? null;
  } catch {
    return null;
  }
}

/**
 * {@link attempt} for a probe that answers later: a module that is not installed, or a config that
 * throws, rejects.
 *
 * @template T
 * @param {() => Promise<T>} fn - Probe
 * @returns {Promise<T | null>} Its result, null on any error or undefined
 */
async function attemptLater(fn) {
  try {
    return (await fn()) ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {string} path - File to read
 * @returns {string | null} Contents or null
 */
function read(path) {
  return attempt(() => readFileSync(path, "utf8"));
}

/**
 * @param {string} cmd - Binary
 * @param {string[]} args - Args
 * @param {string} [cwd] - Working directory
 * @returns {string | null} Trimmed stdout or null
 */
function out(cmd, args, cwd) {
  return attempt(() =>
    execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim(),
  );
}

/**
 * Every configuration flag of a command line, with its value where it takes
 * one, in call order: `["--workers 4", "--headed"]`.
 *
 * @param {string[]} args - The arguments of the call
 * @returns {string[]} The flags, selection flags (`-g`) left out
 */
function cliOverrides(args) {
  /** @type {string[]} */
  const found = [];
  for (let i = 0; i < args.length; i += 1) {
    const [flag = "", inline] = (args[i] ?? "").split(/=(.*)/s);
    if (!flag.startsWith("-")) continue;
    if (SELECTION_FLAGS.has(flag)) {
      if (inline === undefined) i += 1;
      continue;
    }
    const value =
      inline ?? (VALUE_FLAGS.has(flag) ? (args[(i += 1)] ?? null) : null);
    found.push(value === null ? flag : `${flag} ${value}`);
  }
  return found;
}

/**
 * The value a flag carries in `overrides` (from {@link cliOverrides}).
 *
 * @param {string[]} overrides - Flags
 * @param {string[]} names - Spellings of the flag
 * @returns {string | null} Its value, null when absent or valueless
 */
function overrideValue(overrides, names) {
  for (const entry of overrides) {
    const [flag = "", ...value] = entry.split(" ");
    if (names.includes(flag) && value.length) return value.join(" ");
  }
  return null;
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
 * The Playwright block, from the config module itself (resolved, not
 * guessed) with CLI overrides on top. {@link reconcilePlaywright} replaces
 * these with the report's own `config` after the run.
 *
 * @param {string} cwd - The app directory holding playwright.config.ts
 * @param {string[]} overrides - From {@link cliOverrides}
 * @returns {Promise<Record<string, unknown>>} The `env.playwright` block
 */
async function playwrightBlock(cwd, overrides) {
  const file = ["ts", "mts", "js", "mjs"]
    .map((ext) => join(cwd, `playwright.config.${ext}`))
    .find((f) => existsSync(f));
  /** @type {any} */
  const config = file
    ? ((await attemptLater(() => import(pathToFileURL(file).href)))?.default ??
      {})
    : {};
  const num = (/** @type {string | null} */ v) =>
    v === null ? null : Number(v);
  const projects = (config.projects ?? [])
    .map((/** @type {{ name?: string }} */ p) => p.name)
    .filter(Boolean);
  const wanted = overrides
    .filter((o) => o.startsWith("--project "))
    .map((o) => o.slice("--project ".length));
  // playwright-core sits beside @playwright/test in pnpm's store layout.
  const browsers = attempt(() => {
    const test = realpathSync(
      findUp(cwd, "node_modules/@playwright/test") ?? "",
    );
    const playwright = createRequire(join(test, "x.js")).resolve(
      "playwright/package.json",
    );
    const core = createRequire(playwright).resolve(
      "playwright-core/package.json",
    );
    return JSON.parse(read(join(dirname(core), "browsers.json")) ?? "");
  });
  const shell = browsers?.browsers?.find(
    (/** @type {{ name: string }} */ b) => b.name === "chromium-headless-shell",
  );
  return {
    workers_config:
      overrideValue(overrides, ["-j", "--workers"]) ?? config.workers ?? null,
    workers_actual: null,
    fully_parallel: overrides.includes("--fully-parallel")
      ? true
      : (config.fullyParallel ?? false),
    retries:
      num(overrideValue(overrides, ["--retries"])) ?? config.retries ?? 0,
    timeout_ms:
      num(overrideValue(overrides, ["--timeout"])) ?? config.timeout ?? 30000,
    expect_timeout_ms: config.expect?.timeout ?? 5000,
    projects: wanted.length ? wanted : projects,
    headless: overrides.includes("--headed")
      ? false
      : (config.use?.headless ?? true),
    browser_version: shell?.browserVersion ?? null,
  };
}

/**
 * First `rel` found walking up from `cwd`.
 *
 * @param {string} cwd - Start
 * @param {string} rel - Relative path
 * @returns {string | null} Absolute path
 */
function findUp(cwd, rel) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, rel))) return join(dir, rel);
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Replace guesses with what Playwright resolved: after the run, its JSON
 * report carries the config it actually used.
 *
 * @param {Record<string, any>} playwright - The `env.playwright` block (mutated)
 * @param {{ config?: Record<string, any> } | null} report - Parsed results.json
 * @returns {void}
 */
export function reconcilePlaywright(playwright, report) {
  const config = report?.config;
  if (!config) return;
  const project = config.projects?.[0];
  playwright.workers_actual =
    project?.metadata?.actualWorkers ?? config.metadata?.actualWorkers ?? null;
  if (typeof config.fullyParallel === "boolean") {
    playwright.fully_parallel = config.fullyParallel;
  }
  if (project?.retries !== undefined) playwright.retries = project.retries;
  if (project?.timeout !== undefined) playwright.timeout_ms = project.timeout;
  if (config.projects) {
    playwright.projects = config.projects.map(
      (/** @type {{ name: string }} */ p) => p.name,
    );
  }
}

/** The config names Vitest looks for, its own before Vite's. */
const VITEST_CONFIGS = ["vitest", "vite"].flatMap((name) =>
  ["ts", "mts", "cts", "js", "mjs", "cjs"].map(
    (ext) => `${name}.config.${ext}`,
  ),
);

/**
 * The Vitest block, resolved through Vitest's own config loader; defaults are
 * Vitest's (`fileParallelism` true, `isolate` true).
 *
 * @param {string} cwd - Where the vitest config lives
 * @param {string[]} overrides - From {@link cliOverrides}
 * @returns {Promise<Record<string, unknown>>} The `env.vitest` block
 */
async function vitestBlock(cwd, overrides) {
  /** @type {any} */
  const resolved = await attemptLater(async () => {
    const local = findUp(cwd, "node_modules/vitest/dist/node.js");
    if (!local) return null;
    const { resolveConfig } = await import(pathToFileURL(local).href);
    const file = VITEST_CONFIGS.map((name) => join(cwd, name)).find(existsSync);
    if (!file) return (await resolveConfig({ root: cwd })).test;
    // Vitest 5 resolves every project along with the root, which takes seconds; the root's own
    // values are all this block holds.
    const { loadConfigFromFile } = await import(
      pathToFileURL(createRequire(local).resolve("vite")).href
    );
    const loaded = await loadConfigFromFile(
      { command: "serve", mode: "test" },
      file,
      cwd,
    );
    const { projects: _projects, ...test } = loaded?.config.test ?? {};
    return (await resolveConfig({ ...test, root: cwd, config: false })).test;
  });
  const num = (/** @type {string | null} */ v) =>
    v === null ? null : Number(v);
  return {
    pool: resolved?.pool ?? null,
    max_workers:
      num(overrideValue(overrides, ["--maxWorkers", "--max-workers"])) ??
      resolved?.maxWorkers ??
      null,
    min_workers:
      num(overrideValue(overrides, ["--minWorkers"])) ??
      resolved?.minWorkers ??
      null,
    file_parallelism: overrides.includes("--no-file-parallelism")
      ? false
      : resolved
        ? (resolved.fileParallelism ?? true)
        : null,
    isolate: resolved ? (resolved.isolate ?? true) : null,
    environment:
      overrideValue(overrides, ["--environment"]) ??
      resolved?.environment ??
      null,
    test_timeout_ms:
      num(overrideValue(overrides, ["--testTimeout"])) ??
      resolved?.testTimeout ??
      null,
  };
}

/**
 * Collect the `env` block of run.json: tool and runtime versions, the
 * resolved runner configuration, CLI overrides, relevant env vars, the host
 * and the git state. Called once at run start.
 *
 * @param {{ runner: "playwright" | "vitest", cwd: string, args: string[],
 *   repoCwd?: string }} options - `cwd`: where the runner's config lives;
 *   `args`: the arguments the runner was called with; `repoCwd`: the
 *   worktree for git and disk (defaults to `cwd`)
 * @returns {Promise<Record<string, unknown>>} The block; every leaf may be null
 */
export async function collectEnv(options) {
  const { runner, cwd, args } = options;
  const repo = options.repoCwd ?? cwd;
  const overrides = cliOverrides(args);
  const porcelain = out("git", ["status", "--porcelain"], repo);
  return {
    runner,
    tool_version: packageVersion(
      cwd,
      runner === "playwright" ? "@playwright/test" : "vitest",
    ),
    node_version: process.version,
    pnpm_version: out("pnpm", ["-v"], repo),
    playwright:
      runner === "playwright"
        ? await attemptLater(() => playwrightBlock(cwd, overrides))
        : null,
    vitest:
      runner === "vitest"
        ? await attemptLater(() => vitestBlock(cwd, overrides))
        : null,
    cli_overrides: overrides,
    env_vars: Object.fromEntries(
      ENV_VARS.map((k) => [k, process.env[k] ?? null]),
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
