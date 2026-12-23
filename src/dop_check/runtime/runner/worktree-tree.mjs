import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The folder a target's checkout may have beside the project's files: its own run definition. */
export const RUNNER_HIDDEN = ".rwx";

/**
 * The tree of the working tree as it stands, untracked files included and ignored ones not:
 * what `git add -A && git write-tree` gives, through a throwaway index so the real one stays.
 * The runner writes the same of its checkout after the patch, so the two match when the patch
 * carried the local content whole. Both leave out {@link RUNNER_HIDDEN}, which the runner's
 * checkout ignores (measured 2026-11-23): the run definition is not what the body tests.
 *
 * @param {string} cwd - The checkout
 * @param {readonly string[]} [except] - The paths left out; none for a tree the runner's is not
 *   compared with
 * @returns {string | null} The tree hash, null when git cannot say
 */
export function worktreeTree(cwd, except = [RUNNER_HIDDEN]) {
  const dir = mkdtempSync(join(tmpdir(), "dop-check-tree-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    const git = (/** @type {string[]} */ args) =>
      execFileSync("git", args, {
        cwd,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    git(["add", "-A", "--", ".", ...except.map((path) => `:!${path}`)]);
    return git(["write-tree"]);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
