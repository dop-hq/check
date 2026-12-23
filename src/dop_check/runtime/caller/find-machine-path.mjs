import { homedir } from "node:os";
import { dirname, sep } from "node:path";
import process from "node:process";
import { runsDir } from "../runner/runs-dir.mjs";

/**
 * The places only this machine has: a remote body that names one fails on the runner, which
 * has neither this checkout, this home, this run folder nor this node.
 *
 * @param {string} root - The repo root
 * @param {NodeJS.ProcessEnv} env - Environment (`DOP_CHECK_RUNS_DIR`)
 * @returns {string[]} The places, without one so short it would match every path
 */
export function machinePlaces(root, env) {
  return [root, homedir(), runsDir(env), dirname(process.execPath)].filter(
    (place) => place.length > 1,
  );
}

/**
 * The first argument of a body that names a place of this machine.
 *
 * @param {string[]} body - Command and arguments a remote runner starts
 * @param {string[]} places - The machine's places ({@link machinePlaces})
 * @returns {string | null} The argument, null when the body runs anywhere
 */
export function findMachinePath(body, places) {
  return (
    body.find((arg) =>
      places.some((place) => arg === place || arg.includes(`${place}${sep}`)),
    ) ?? null
  );
}
