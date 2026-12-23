import { fstatSync, statSync } from "node:fs";

/** Set to the log path in the environment of children whose output is already appended there. */
export const OUTPUT_TEED_ENV = "DOP_CHECK_OUTPUT_TEED";

/**
 * The stdio descriptors of this process that are the file itself, as when an agent starts
 * the runner with `> log.txt`.
 *
 * @param {string} file - The log path
 * @returns {number[]} Those of fd 1 and fd 2 that are that file
 */
export function stdioFdsOf(file) {
  try {
    const log = statSync(file);
    return [1, 2].filter((fd) => {
      const stat = fstatSync(fd);
      return stat.dev === log.dev && stat.ino === log.ino;
    });
  } catch {
    return [];
  }
}
