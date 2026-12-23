#!/usr/bin/env node
import { join } from "node:path";
import process from "node:process";
import { USAGE_EXIT } from "./ask-rules.mjs";
import { ProjectError, findProject } from "./find-project.mjs";
import { REMOTE_FAILED_EXIT } from "../runner/remote-result.mjs";
import { VERSION } from "../runner/version.mjs";
import { runCheck } from "./run-check.mjs";

/** The command `dop check`. */

const USAGE = `usage: dop check <kind> [args]

kinds of a project that names no rules of its own:
  test [<file>…] [vitest args]      the named test files, else the whole suite
  related [<file>…] [vitest args]   the tests that reach the changes since the default branch,
                                    or the named files
  e2e [<file>[:<line>]…] [playwright args]
                                    the named Playwright tests, else all
each of them takes
  --intent red|wip|regression       red: every test has to be red
  --expect-red "<file>::<title>"    this test has to be red, and no other may be
A project with rules (dop-check.json) names its own kinds.

flags of every kind:
  --log            print the run's output as it comes, in place of the digest
  --ignore-slots   start at once, without waiting for or taking workers
  --fresh          run although an ended run over the same content would answer

  --version, --help

dop burst decides by its policy where a run goes: dop burst --status shows the runs.

exit: the code of the tests; 76 no workers in time, 78 no verdict (neither red nor green),
  79 cancelled, 64 a call it cannot read
`;

/**
 * Run one call of the command.
 *
 * @param {string[]} argv - The kind and its arguments
 * @returns {Promise<number>} The exit code
 */
async function main(argv) {
  const [kind] = argv;
  if (kind === "--version") {
    process.stdout.write(`dop-check ${VERSION}\n`);
    return 0;
  }
  if (kind === "--help" || kind === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!kind || kind.startsWith("-")) {
    process.stderr.write(USAGE);
    return USAGE_EXIT;
  }
  let project;
  try {
    project = findProject(process.cwd());
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    process.stderr.write(`dop check: nothing ran: ${error.message}\n`);
    return REMOTE_FAILED_EXIT;
  }
  const { folder, root } = project;
  return runCheck(argv, {
    rules: project.rules ?? [
      process.execPath,
      join(import.meta.dirname, "default-rules.mjs"),
      folder,
      root,
    ],
    root,
    digest: true,
  });
}

process.exitCode = await main(process.argv.slice(2));
