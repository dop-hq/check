import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  attempt,
  attemptLater,
  findUp,
  overrideValue,
  read,
} from "./env-probes.mjs";

/** What a run's record says of Playwright. */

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

/** @type {import("./adapters.mjs").RecordBlock} */
export const playwrightRecord = {
  package: "@playwright/test",
  valueFlags: [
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
    "-c",
    "--config",
    "--reporter",
  ],
  selectionFlags: ["-g", "--grep", "--grep-invert"],
  envVars: ["PWDEBUG"],
  read: playwrightBlock,
};
