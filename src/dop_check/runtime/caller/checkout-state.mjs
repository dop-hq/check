import { execFileSync } from "node:child_process";

/**
 * Run git in the checkout.
 *
 * @param {string} cwd - The checkout
 * @param {string[]} args - git's arguments
 * @returns {string | null} Its trimmed output, null when it failed
 */
function git(cwd, args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * The checkout as a stamp needs it: HEAD, and whether the tree is clean.
 *
 * @param {string} cwd - The checkout
 * @returns {{ head: string | null, clean: boolean }} The state
 */
export function snapshot(cwd) {
  return {
    head: git(cwd, ["rev-parse", "HEAD"]),
    clean: git(cwd, ["status", "--porcelain"]) === "",
  };
}
