import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { VERSION } from "../runner/version.mjs";

/** The file in which a project says which `dop check` it was tested with and names its rules. */
export const CONFIG_FILE = "dop-check.json";

/** What makes a folder a project where no {@link CONFIG_FILE} does. */
const PACKAGE_FILE = "package.json";

/** The keys a {@link CONFIG_FILE} may have. */
const KEYS = ["version", "rules", "serve"];

/**
 * Whether a value is a command, one text for each word.
 *
 * @param {unknown} value - The value
 * @returns {value is string[]} True when it is
 */
export const isCommand = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((word) => typeof word === "string" && word !== "");

/** What cannot be read of a project, in the words the caller sees. */
export class ProjectError extends Error {}

/**
 * Whose tests a call runs.
 *
 * @typedef {object} Project
 * @property {string} folder - The project's folder, absolute
 * @property {string} root - The root of the git checkout it is in, the folder itself without one
 * @property {string[] | null} rules - The command of its rules, null when it names none
 * @property {string[] | null} serve - The command of the server its e2e tests need, null when it names none
 */

/**
 * The nearest folder, from one upwards, that holds a file.
 *
 * @param {string} from - Where to start, absolute
 * @param {string} name - The file
 * @returns {string | null} The folder, null when none has it
 */
function nearestWith(from, name) {
  for (let at = from; ; at = dirname(at)) {
    if (existsSync(join(at, name))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * The root of the git checkout a folder is in.
 *
 * @param {string} folder - The folder, absolute
 * @returns {string} The root, the folder itself without a checkout
 */
function checkoutRoot(folder) {
  try {
    return execFileSync("git", ["-C", folder, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\r?\n$/, "");
  } catch {
    return folder;
  }
}

/**
 * Read a project's {@link CONFIG_FILE}.
 *
 * @param {string} file - The file
 * @returns {{ version?: string, rules?: string[], serve?: string[] }} What it says
 * @throws {ProjectError} When it is no object of the known keys
 */
function readConfig(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new ProjectError(
      `${file} is no JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (config === null || typeof config !== "object" || Array.isArray(config))
    throw new ProjectError(`${file} holds no object`);
  const unknown = Object.keys(config).filter((key) => !KEYS.includes(key));
  if (unknown.length > 0)
    throw new ProjectError(
      `${file} has unknown keys: ${unknown.join(", ")} (known: ${KEYS.join(", ")})`,
    );
  const { version } = config;
  if (version !== undefined && typeof version !== "string")
    throw new ProjectError(`${file}: «version» is a text`);
  for (const key of ["rules", "serve"])
    if (config[key] !== undefined && !isCommand(config[key]))
      throw new ProjectError(
        `${file}: «${key}» is a command, one text for each word`,
      );
  if (config.rules && config.serve)
    throw new ProjectError(
      `${file}: a project with «rules» names «serve» in its plans`,
    );
  return config;
}

/**
 * Find the project a call is made in: the nearest folder with a {@link CONFIG_FILE}, else the nearest
 * one with a `package.json`.
 *
 * @param {string} cwd - The caller's folder
 * @returns {Project} The project
 * @throws {ProjectError} When there is none, its config cannot be read, or it names another version
 *   of `dop check` than this one
 */
export function findProject(cwd) {
  const from = realpathSync(cwd);
  const configured = nearestWith(from, CONFIG_FILE);
  const folder = configured ?? nearestWith(from, PACKAGE_FILE);
  if (!folder)
    throw new ProjectError(
      `no ${CONFIG_FILE} and no ${PACKAGE_FILE} in ${from} or above it`,
    );
  const root = checkoutRoot(folder);
  if (!configured) return { folder, root, rules: null, serve: null };
  const { version, rules, serve } = readConfig(join(folder, CONFIG_FILE));
  if (version !== undefined && version !== VERSION)
    throw new ProjectError(
      `${join(folder, CONFIG_FILE)} names dop-check ${version}, installed is ${VERSION}`,
    );
  return {
    folder,
    root,
    // The rules start in the caller's folder, so a file of the project is named from here.
    rules:
      rules?.map((word) =>
        word.startsWith("./") ? resolve(folder, word) : word,
      ) ?? null,
    serve: serve ?? null,
  };
}
