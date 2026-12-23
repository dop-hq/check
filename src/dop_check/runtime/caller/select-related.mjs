import { execFileSync } from "node:child_process";
import { basename, dirname, relative, resolve, sep } from "node:path";

/**
 * Which files a `related` run hands to Vitest: what changed in the checkout since it left the
 * default branch, committed or not. Vitest follows the imports of each test file, so a change it
 * cannot follow runs the whole suite.
 */

/** Files whose change can reach every test, by their name in the project's folder or above it. */
const REACHES_ALL =
  /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|\.npmrc|dop-check\.json|tsconfig.*\.json|(?:vite|vitest)\.(?:config|workspace|projects)\..+)$/;

/** A file a test can import. */
const MODULE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|json|css|scss|less|wasm|graphql|gql)$/;

/** A test file. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * Run git and read what it prints.
 *
 * @param {string} root - The checkout
 * @param {string[]} args - Its arguments
 * @returns {string | null} Its output, null when it failed
 */
function git(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * The branch changes are measured from: the remote's default branch, else a local `main` or `master`.
 *
 * @param {string} root - The checkout
 * @returns {string | null} The branch, null when there is none
 */
function defaultBranch(root) {
  const remote = git(root, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ])?.trim();
  if (remote) return remote;
  return (
    ["origin/main", "origin/master", "main", "master"].find(
      (name) =>
        git(root, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]) !==
        null,
    ) ?? null
  );
}

/**
 * Select the files of a `related` run.
 *
 * @param {{ folder: string, root: string }} places - The project's folder and the checkout's root
 * @returns {{ files: string[], whole: string | null, base: string | null }} The changed files as
 *   Vitest takes them in the project's folder, or why the whole suite runs, and the branch it was
 *   measured from
 */
export function selectRelated({ folder, root }) {
  if (git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]) === null)
    return { files: [], whole: "the checkout has no commit", base: null };
  const base = defaultBranch(root);
  if (base === null)
    return {
      files: [],
      whole: "no default branch to measure a change from",
      base,
    };
  const from = git(root, ["merge-base", base, "HEAD"])?.trim();
  if (!from)
    return { files: [], whole: `no commit in common with ${base}`, base };
  const changed = git(root, [
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    from,
  ]);
  const added = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (changed === null || added === null)
    return { files: [], whole: "git cannot name the changes", base };

  /** @type {{ path: string, gone: boolean }[]} */
  const changes = added
    .split("\0")
    .filter(Boolean)
    .map((path) => ({ path, gone: false }));
  const fields = changed.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2)
    changes.push({ path: fields[i + 1] ?? "", gone: fields[i] === "D" });

  for (const { path, gone } of changes) {
    const at = dirname(resolve(root, path));
    const holds =
      folder === at || folder.startsWith(at === sep ? at : `${at}${sep}`);
    const inside = `${at}${sep}`.startsWith(`${folder}${sep}`);
    if (REACHES_ALL.test(basename(path)) && (holds || inside))
      return { files: [], whole: `${path} changed`, base };
    // Vitest cannot follow an import to a file that is gone.
    if (gone && MODULE.test(path) && !TEST_FILE.test(path))
      return { files: [], whole: `${path} is gone`, base };
  }
  return {
    files: changes
      .filter(({ path, gone }) => !gone && MODULE.test(path))
      .map(({ path }) =>
        relative(folder, resolve(root, path)).split(sep).join("/"),
      )
      .sort(),
    whole: null,
    base,
  };
}
