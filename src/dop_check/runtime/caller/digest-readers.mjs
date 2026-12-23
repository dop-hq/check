/**
 * What the digest reads of each framework's log and report, one reader each. The digest asks every
 * reader, since the log of one run can hold the output of several frameworks.
 */

import { LOCATION, kindOf } from "./error-kind.mjs";
import { playwrightReader } from "./playwright-reader.mjs";
import { vitestReader } from "./vitest-reader.mjs";

/**
 * One red of a log.
 *
 * @typedef {object} Red
 * @property {string} where - `<file> › <test name>`
 * @property {"assertion" | "locator" | "timeout" | "setup" | "lint" | "crash"} kind - What failed
 * @property {string} first - The first error line, the key of its group
 * @property {string} at - `path:line`, or an empty string
 * @property {string[]} detail - An assertion's diff lines after the first error line, up to
 *   `DETAIL_LINES` (`diff-lines.mjs`)
 * @property {number} detailMore - Lines of that diff cut off
 * @property {string} [project] - The project it ran in, for a framework that runs one test once for
 *   each; `where` then ends in ` [<project>]`
 * @property {boolean} [steps] - Its name can go on with the step the test failed in
 */

/**
 * A red as a line of a log names it.
 *
 * @typedef {object} NamedRed
 * @property {string} file - Its file
 * @property {string[]} name - Its groups and its title
 * @property {string} [at] - `path:line`, when the line says it
 * @property {string} [project] - The project it ran in
 * @property {boolean} [steps] - Its name can go on with the step the test failed in
 */

/**
 * What a run left of a red: the state of the page and the paths of its files.
 *
 * @typedef {{ state: string, paths: string[] }} Artefact
 */

/**
 * Reads one framework's output.
 *
 * @typedef {object} Reader
 * @property {(line: string) => NamedRed | null} red - The red a line of a log starts the block of
 * @property {boolean} [shares] - Several reds with one error stand as lines over one block
 * @property {(text: string) => Red["kind"] | null} [kind] - What an error text is, where the
 *   framework knows more than the usual words
 * @property {(lines: string[], from: number) => { detail: string[], detailMore: number }} [diff] - What
 *   an assertion expected and got, whose red stands before the line `from`
 * @property {(log: string) => { passed: number, total: number } | null} [summary] - The counts its
 *   output ends with
 * @property {(report: any, worktree: unknown) => Red[]} [reds] - The reds its JSON report names, for a
 *   framework whose log can leave some out; the worktree is the run's, from which files are named
 * @property {(report: any, folder: string) => Map<string, Artefact>} [artefacts] - Per red's `where`
 *   what the run left of it in its run folder
 */

/** The readers by the name of their adapter. @type {Record<string, Reader>} */
export const READERS = { vitest: vitestReader, playwright: playwrightReader };

/**
 * Read the reds of a log. A test the log names twice (a framework repeats its failures in a summary)
 * is one red.
 *
 * @param {string[]} lines - The log's lines, without colour codes
 * @returns {Red[]} The reds in log order
 */
export function redsOf(lines) {
  const readers = Object.values(READERS);
  const startOf = (/** @type {string} */ line) => {
    for (const reader of readers) {
      const named = reader.red(line);
      if (named) return { reader, named };
    }
    return null;
  };
  /** @type {Red[]} */
  const reds = [];
  const seen = new Set();
  for (const [i, line] of lines.entries()) {
    const start = startOf(line);
    if (!start) continue;
    const { reader, named } = start;
    const where = `${[named.file, ...named.name].join(" › ")}${named.project ? ` [${named.project}]` : ""}`;
    if (seen.has(where)) continue;
    seen.add(where);
    const block = [];
    for (let j = i + 1; j < lines.length && block.length < 8; j += 1) {
      const next = lines[j] ?? "";
      const other = startOf(next);
      if (other && !(other.reader.shares && block.length === 0)) break;
      if (!other && next.trim()) block.push(next.trim());
    }
    const text = block.join("\n");
    const kind = reader.kind?.(text) ?? kindOf(text);
    const stack = LOCATION.exec(block.find((l) => LOCATION.test(l)) ?? "");
    reds.push({
      where,
      kind,
      first: block.find((l) => !l.startsWith("❯")) ?? "",
      at: named.at ?? (stack ? `${stack[1] ?? ""}:${stack[2] ?? ""}` : ""),
      ...(named.project ? { project: named.project } : {}),
      ...(named.steps ? { steps: true } : {}),
      ...((["assertion", "locator"].includes(kind) &&
        reader.diff?.(lines, i + 1)) || {
        detail: [],
        detailMore: 0,
      }),
    });
  }
  return reds;
}
