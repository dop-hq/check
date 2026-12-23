import { isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";

/** What Playwright's JSON report says, test by test. */

/**
 * One test of the report in one project.
 *
 * @typedef {object} ReportTest
 * @property {string} file - Its file, relative to the report's root folder
 * @property {number} line - Its line
 * @property {number} column - Its column, which tells tests of one line apart
 * @property {string[]} names - Its groups and its title, with the tags the log prints behind it
 * @property {string} project - Its project, empty for the only one without a name
 * @property {"expected" | "unexpected" | "flaky" | "skipped"} status - How it ended
 * @property {string} expectedStatus - How it was to end: `skipped` for one that is left out on purpose
 * @property {any[]} results - Its tries
 */

/**
 * The tests of a report.
 *
 * @param {any} report - `results.json`
 * @returns {ReportTest[]} One for each test and project, none for a report of another framework
 */
export function testsOf(report) {
  /** @type {ReportTest[]} */
  const tests = [];
  const everywhere = report?.config?.tags ?? [];
  const walk = (/** @type {any} */ suite, /** @type {string[]} */ groups) => {
    for (const spec of suite.specs ?? []) {
      const said = [...groups, spec.title];
      const tags = (spec.tags ?? [])
        .map((/** @type {string} */ tag) =>
          tag.startsWith("@") ? tag : `@${tag}`,
        )
        .filter(
          (/** @type {string} */ tag) =>
            !said.some((name) => name.includes(tag)) &&
            !everywhere.includes(tag),
        );
      for (const test of spec.tests ?? [])
        tests.push({
          file: spec.file ?? "",
          line: spec.line ?? 0,
          column: spec.column ?? 0,
          names: [...groups, [spec.title, ...tags].join(" ")],
          project: test.projectName ?? "",
          status: test.status,
          expectedStatus: test.expectedStatus ?? "passed",
          results: test.results ?? [],
        });
    }
    for (const child of suite.suites ?? [])
      walk(child, [...groups, child.title]);
  };
  for (const file of report?.suites ?? []) walk(file, []);
  return tests;
}

/**
 * The errors no test owns: a file that does not load, a server that does not start, a run that found
 * no test or ran out of time.
 *
 * @param {any} report - `results.json`
 * @returns {{ text: string, file: string, line: number | null }[]} Each with its place, the file absolute
 *   and empty when it has none
 */
export function errorsOf(report) {
  return (report?.errors ?? []).map((/** @type {any} */ error) => {
    // A module that is not found has no place but `<anonymous>`; its message names the file.
    const placed =
      isAbsolute(error?.location?.file ?? "") &&
      !error.location.file.endsWith("<anonymous>");
    return {
      text: stripVTControlCharacters(
        String(error?.message ?? error?.value ?? "an error without a message"),
      ),
      file: placed ? error.location.file : "",
      line: placed ? (error.location.line ?? null) : null,
    };
  });
}
