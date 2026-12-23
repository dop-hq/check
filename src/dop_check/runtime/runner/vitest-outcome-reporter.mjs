// A Vitest reporter that writes which test files failed, for the isolated
// retry and for the project's rules.
//
// `vitest.config.mts` adds it when `DOP_CHECK_VITEST_OUTCOME` names a file; a run that names its
// reporters on the command line names it by path, and it reads the file name from the
// environment. Without one it writes nothing. The
// file gets `{ reason, unhandled, failed, projects, tests }`: Vitest's own end reason, the
// count of unhandled errors (which no test file owns), the repo-relative
// paths of the failed test files, each failed file's project, and every test
// by file, full name, project and status (`vitest-adapter.mjs` reads it). Vitest's JSON reporter cannot stand in for
// it: its `success` ignores unhandled errors, and a red run whose failure no
// file owns must not pass for a run that names every red.

import { writeFileSync } from "node:fs";
import { relative } from "node:path";

/** What the states of an ended run's tests are called; one still pending never ran. @type {Record<string, string>} */
const STATUS = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  pending: "skipped",
};

export default class OutcomeReporter {
  /** @param {{ file?: string }} [options] - Where the outcome JSON goes, default `DOP_CHECK_VITEST_OUTCOME` */
  constructor({ file } = {}) {
    this.file = file ?? process.env.DOP_CHECK_VITEST_OUTCOME ?? "";
  }

  /** @param {import("vitest/node").Vitest} vitest - The run, its config resolved */
  onInit(vitest) {
    this.root = vitest.config.root;
    this.pattern = vitest.config.testNamePattern;
    this.narrowed = Boolean(vitest.config.tagsFilter?.length);
  }

  /** @param {ReadonlyArray<import("vitest/node").TestSpecification>} specs - The files the run is to run */
  onTestRunStart(specs) {
    if (specs.some((s) => s.testLines?.length || s.testIds?.length))
      this.narrowed = true;
  }

  /**
   * Vitest reports a test the call did not select as skipped. By a name pattern the two can be told
   * apart; by lines or tags they cannot, and every skipped test is left out.
   *
   * @param {import("vitest/node").TestCase} test - A test
   * @returns {boolean} Whether the call selected it
   */
  isSelected(test) {
    if (STATUS[test.result().state] !== "skipped") return true;
    if (this.narrowed) return false;
    const { fullName } = test;
    return (
      !this.pattern ||
      this.pattern.test(fullName.replaceAll(" > ", " ")) ||
      this.pattern.test(fullName)
    );
  }

  /** @param {import("vitest/node").TestModule} module - A test file @returns {string} Its path below the root */
  pathOf(module) {
    return relative(this.root ?? process.cwd(), module.moduleId).replaceAll(
      "\\",
      "/",
    );
  }

  /**
   * @param {ReadonlyArray<import("vitest/node").TestModule>} testModules - The run's files
   * @param {ReadonlyArray<unknown>} unhandledErrors - The errors no test file owns
   * @param {import("vitest/node").TestRunEndReason} reason - Vitest's own end reason
   */
  onTestRunEnd(testModules, unhandledErrors, reason) {
    if (!this.file) return;
    const red = testModules.filter((module) => module.state() === "failed");
    writeFileSync(
      this.file,
      JSON.stringify({
        reason,
        unhandled: unhandledErrors.length,
        failed: red.map((module) => this.pathOf(module)).sort(),
        projects: Object.fromEntries(
          red.map((module) => [this.pathOf(module), module.project?.name]),
        ),
        tests: testModules.flatMap((module) =>
          [...module.children.allTests()]
            .filter((test) => this.isSelected(test))
            .map((test) => ({
              file: this.pathOf(module),
              name: test.fullName,
              project: module.project?.name,
              status: STATUS[test.result().state],
            })),
        ),
      }),
    );
  }
}
