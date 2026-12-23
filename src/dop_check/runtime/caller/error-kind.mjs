/** What an error text says of the failure, in the words every framework uses. */

/**
 * What kind of failure an error text is.
 *
 * @param {string} text - The first error line and the lines after it
 * @returns {import("./digest-readers.mjs").Red["kind"]} The kind
 */
export function kindOf(text) {
  if (
    /Cannot find module|Failed to resolve|SyntaxError|error TS\d+|ENOENT/.test(
      text,
    )
  )
    return "setup";
  if (/timed out|Timeout:|exceeded/i.test(text)) return "timeout";
  if (/AssertionError|expect\(|expected /i.test(text)) return "assertion";
  if (/eslint|✖ \d+ problems?/i.test(text)) return "lint";
  return "crash";
}

/** A stack line that names a place in the code. */
export const LOCATION = /❯\s+(\S+?):(\d+)(?::\d+)?\s*$/;
