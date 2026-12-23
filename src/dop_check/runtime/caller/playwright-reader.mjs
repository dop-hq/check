import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { errorsOf, testsOf } from "../runner/playwright-report.mjs";
import { cutDiff } from "./diff-lines.mjs";
import { kindOf } from "./error-kind.mjs";

/** What the digest reads of Playwright: the failures of its `list` reporter and its JSON report. */

/** A failure's first line: `  1) [chromium] › a.spec.ts:12:3 › group › title ────`. */
const FAIL =
  /^\s*\d+\)\s+(?:\[([^\]]*)\]\s+›\s+)?(\S.*?):(\d+):\d+\s+›\s+(.*?)\s*─*\s*$/;

/**
 * One line of what `error-context.md` says the page showed at a red: the
 * focused element, an open dialog and the first heading of its snapshot.
 *
 * @param {string} path - The `error-context.md` file
 * @returns {string} The line, `page state not read` without a snapshot
 */
function pageState(path) {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return "page state not read";
  }
  const snapshot = text.split("# Page snapshot")[1] ?? "";
  const label = (/** @type {RegExp} */ re) => re.exec(snapshot)?.[1]?.trim();
  const parts = [
    label(/^\s*- (.*?)\s*\[active\]/m) &&
      `focus on ${label(/^\s*- (.*?)\s*\[active\]/m)}`,
    label(/^\s*- (dialog[^[\n]*)/m) &&
      `open ${label(/^\s*- (dialog[^[\n]*)/m)}`,
    label(/^\s*- (heading "[^"]*")/m) &&
      `visible ${label(/^\s*- (heading "[^"]*")/m)}`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("; ") : "page state not read";
}

/**
 * A file of a run as this machine holds it. A report from a target names the target's paths, while
 * the files came home in the run folder.
 *
 * @param {string} path - The path in the report
 * @param {any} report - The report, which names each project's output folder
 * @param {string} folder - The run folder
 * @returns {string} The path here, the report's own when the file is not in the run folder
 */
function atHome(path, report, folder) {
  for (const { outputDir } of report?.config?.projects ?? []) {
    if (typeof outputDir !== "string") continue;
    const inside = relative(outputDir, path);
    const here = join(folder, "test-results", inside);
    if (!inside.startsWith("..") && existsSync(here)) return here;
  }
  return path;
}

/** A test as the log names its file: from the folder of the config. @param {any} report @param {string} file @returns {string} */
const fromConfig = (report, file) => {
  const { rootDir = "", configFile } = report?.config ?? {};
  return relative(
    configFile ? dirname(configFile) : rootDir,
    resolve(rootDir, file),
  );
};

/**
 * The artefacts of the reds in a Playwright JSON report.
 *
 * @param {any} report - `results.json`
 * @param {string} folder - The run folder
 * @returns {Map<string, import("./digest-readers.mjs").Artefact>} Per red's `where` its page state and artefact paths
 */
function artefactsOf(report, folder) {
  return new Map(
    testsOf(report)
      .filter((test) => test.status === "unexpected")
      .map((test) => {
        const paths = test.results
          .flatMap((result) => result.attachments ?? [])
          .map((/** @type {any} */ a) => a.path)
          .filter((/** @type {unknown} */ p) => typeof p === "string")
          .map((/** @type {string} */ p) => atHome(p, report, folder));
        const context = paths.find((/** @type {string} */ p) =>
          p.endsWith("error-context.md"),
        );
        return [
          `${[fromConfig(report, test.file), ...test.names].join(" › ")}${test.project ? ` [${test.project}]` : ""}`,
          {
            state: context ? pageState(context) : "page state not read",
            paths,
          },
        ];
      }),
  );
}

/**
 * What went wrong outside every test, which the log prints without the head of a red: a file that
 * does not load, a server that does not start, a selection that names no test.
 *
 * @param {any} report - `results.json`
 * @returns {import("./digest-readers.mjs").Red[]} One red each
 */
function errorReds(report) {
  return errorsOf(report).map(({ text, file, line }) => {
    const where = file ? fromConfig(report, file) : "the run";
    return {
      where,
      kind: kindOf(text),
      first: text.split("\n").find((l) => l.trim()) ?? "",
      at: file && line !== null ? `${where}:${String(line)}` : "",
      detail: [],
      detailMore: 0,
    };
  });
}

/**
 * What an assertion expected and got: the lines between its first line and the code it stands in.
 *
 * @param {string[]} lines - The log
 * @param {number} from - The line after the head of the red
 * @returns {{ detail: string[], detailMore: number }} The lines the handback prints and how many more there are
 */
function diffAfter(lines, from) {
  let at = from;
  while (at < lines.length && !(lines[at] ?? "").trim()) at += 1;
  /** @type {string[]} */
  const diff = [];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(?:>?\s*\d+ \||at |Error Context: |attachment #)/.test(line))
      break;
    if (FAIL.test(line)) break;
    if (line.trim()) diff.push(line.replace(/^ {4}/, "").trimEnd());
  }
  return cutDiff(diff);
}

/** @type {import("./digest-readers.mjs").Reader} */
export const playwrightReader = {
  red(line) {
    const match = FAIL.exec(line);
    if (!match) return null;
    const [, project, file = "", at = "", name = ""] = match;
    return {
      file,
      name: name.split(" › "),
      at: `${file}:${at}`,
      ...(project ? { project } : {}),
      steps: true,
    };
  },
  kind: (text) =>
    // A setup error names what is missing, whatever the locator.
    kindOf(text) !== "setup" && /locator|getBy/i.test(text) ? "locator" : null,
  diff: diffAfter,
  reds: errorReds,
  artefacts: artefactsOf,
};
