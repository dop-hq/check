import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Probes for a run's record: each answers null where a value cannot be found, and none throws. */

/**
 * Run `fn`, returning null instead of throwing.
 *
 * @template T
 * @param {() => T} fn - Probe
 * @returns {T | null} Its result, null on any error or undefined
 */
export function attempt(fn) {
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
export async function attemptLater(fn) {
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
export function read(path) {
  return attempt(() => readFileSync(path, "utf8"));
}

/**
 * @param {string} cmd - Binary
 * @param {string[]} args - Args
 * @param {string} [cwd] - Working directory
 * @returns {string | null} Trimmed stdout or null
 */
export function out(cmd, args, cwd) {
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
 * The value a flag carries in `overrides` (from {@link cliOverrides}).
 *
 * @param {string[]} overrides - Flags
 * @param {string[]} names - Spellings of the flag
 * @returns {string | null} Its value, null when absent or valueless
 */
export function overrideValue(overrides, names) {
  for (const entry of overrides) {
    const [flag = "", ...value] = entry.split(" ");
    if (names.includes(flag) && value.length) return value.join(" ");
  }
  return null;
}

/**
 * First `rel` found walking up from `cwd`.
 *
 * @param {string} cwd - Start
 * @param {string} rel - Relative path
 * @returns {string | null} Absolute path
 */
export function findUp(cwd, rel) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, rel))) return join(dir, rel);
    if (dirname(dir) === dir) return null;
  }
}
