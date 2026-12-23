import { kindOf } from "./error-kind.mjs";

/** What the digest reads of Vitest: its `FAIL` blocks, its summary and its JSON report. */

/** @typedef {import("./digest-readers.mjs").Red} Red */

/** Most lines of an assertion's diff the handback prints under its red. */
export const DETAIL_LINES = 12;

/**
 * A Vitest failure line. The project badge before the file stands between pipes, or, in
 * colour, as a bare word set off by two spaces, which holds no `/` or `.` as a file does.
 */
const FAIL =
  /^\s*FAIL\s+(?:\|[^|]*\|\s+|[^\s/.|]+(?: \([^)]*\))?\s{2,})?(\S.*?)\s*$/;
/**
 * The lines of an assertion's diff: those after its first error line up to the stack
 * (`❯`), the next red or the end of the failure block, blank lines left out.
 *
 * @param {string[]} lines - The log
 * @param {number} from - The line after the `FAIL` line
 * @returns {{ detail: string[], detailMore: number }} The first {@link DETAIL_LINES} lines and how many more there are
 */
function diffAfter(lines, from) {
  let at = from;
  while (
    at < lines.length &&
    (!(lines[at] ?? "").trim() || FAIL.test(lines[at] ?? ""))
  )
    at += 1;
  /** @type {string[]} */
  const diff = [];
  for (let j = at + 1; j < lines.length; j += 1) {
    const line = lines[j] ?? "";
    if (/^\s*❯|^⎯/.test(line) || FAIL.test(line)) break;
    if (line.trim()) diff.push(line.trimEnd());
  }
  return {
    detail: diff.slice(0, DETAIL_LINES),
    detailMore: Math.max(0, diff.length - DETAIL_LINES),
  };
}

/**
 * The reds of a Vitest JSON report: each failed test, and each failed file with no failed test
 * (a file that did not load), its path relative to the worktree the run named.
 *
 * @param {any} report - `results.json`
 * @param {unknown} worktree - `worktree` of `run.json`
 * @returns {Red[]} The reds in report order
 */
function reportReds(report, worktree) {
  if (!Array.isArray(report?.testResults)) return [];
  const prefix = typeof worktree === "string" ? `${worktree}/` : null;
  /** @type {Red[]} */
  const reds = [];
  const red = (/** @type {string} */ where, /** @type {string} */ text) => {
    const first =
      text
        .split("\n")
        .map((l) => l.trim())
        .find(Boolean) ?? "";
    reds.push({
      where,
      kind: kindOf(text),
      first,
      at: "",
      detail: [],
      detailMore: 0,
    });
  };
  for (const file of report.testResults) {
    const name = String(file?.name ?? "");
    const path =
      prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
    const failed = (file?.assertionResults ?? []).filter(
      (/** @type {any} */ a) => a?.status === "failed",
    );
    for (const a of failed)
      red(
        [path, ...(a.ancestorTitles ?? []), a.title].join(" › "),
        String(a.failureMessages?.[0] ?? ""),
      );
    if (failed.length === 0 && file?.status === "failed")
      red(path, String(file.message ?? ""));
  }
  return reds;
}

/** @type {import("./digest-readers.mjs").Reader} */
export const vitestReader = {
  red(line) {
    const match = FAIL.exec(line);
    if (!match) return null;
    const [file = "", ...name] = (match[1] ?? "").split(" > ");
    // A file that did not load is named twice: `a.test.ts [ a.test.ts ]`.
    return { file: file.replace(/\s+\[ [^\]]* \]$/, ""), name };
  },
  shares: true,
  diff: diffAfter,
  summary(log) {
    const line = [...log.matchAll(/^\s*Tests\s+(.*?)\((\d+)\)\s*$/gm)].at(-1);
    return line
      ? {
          passed: Number(/(\d+) passed/.exec(line[1] ?? "")?.[1] ?? 0),
          total: Number(line[2]),
        }
      : null;
  },
  reds: reportReds,
};
