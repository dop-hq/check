// A Vitest reporter that writes which test files failed, for the isolated
// retry and for the project's rules.
//
// `vitest.config.mts` adds it when `DOP_CHECK_VITEST_OUTCOME` names a file; a run that names its
// reporters on the command line names it by path, and it reads the file name from the
// environment. Without one it writes nothing. The
// file gets `{ reason, unhandled, failed, projects, tests }`: Vitest's own end reason, the
// count of unhandled errors (which no test file owns), the repo-relative
// paths of the failed test files, each failed file's project, and the failed
// tests by file, full name and project (the isolated retry's ledger lines and their lane, vitest-retry.mjs). Vitest's JSON reporter cannot stand in for
// it: its `success` ignores unhandled errors, and a red run whose failure no
// file owns must not pass for a run that names every red.

import { writeFileSync } from "node:fs";
import { relative } from "node:path";

export default class OutcomeReporter {
  /** @param {{ file?: string }} [options] - Where the outcome JSON goes, default `DOP_CHECK_VITEST_OUTCOME` */
  constructor({ file } = {}) {
    this.file = file ?? process.env.DOP_CHECK_VITEST_OUTCOME ?? "";
  }

  onInit(ctx) {
    this.root = ctx.config.root;
  }

  onTestRunEnd(testModules, unhandledErrors, reason) {
    if (!this.file) return;
    const failed = testModules
      .filter((module) => module.state() === "failed")
      .map((module) =>
        relative(this.root ?? process.cwd(), module.moduleId).replaceAll(
          "\\",
          "/",
        ),
      )
      .sort();
    const projects = Object.fromEntries(
      testModules
        .filter((module) => module.state() === "failed")
        .map((module) => [
          relative(this.root ?? process.cwd(), module.moduleId).replaceAll(
            "\\",
            "/",
          ),
          module.project?.name,
        ]),
    );
    const tests = testModules.flatMap((module) =>
      [...module.children.allTests("failed")].map((test) => ({
        file: relative(this.root ?? process.cwd(), module.moduleId).replaceAll(
          "\\",
          "/",
        ),
        name: test.fullName,
        project: module.project?.name,
      })),
    );
    writeFileSync(
      this.file,
      JSON.stringify({
        reason,
        unhandled: unhandledErrors.length,
        failed,
        projects,
        tests,
      }),
    );
  }
}
