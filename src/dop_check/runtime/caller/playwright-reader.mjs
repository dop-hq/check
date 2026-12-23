import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { kindOf } from "./error-kind.mjs";

/** What the digest reads of Playwright: the failures of its `list` reporter and its JSON report. */

/** A failure's first line: `  1) [chromium] › a.spec.ts:12:3 › group › title ────`. */
const FAIL =
  /^\s*\d+\)\s+(?:\[[^\]]*\]\s+›\s+)?(\S+?):(\d+):\d+\s+›\s+(.*?)\s*─*\s*$/;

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
 * The artefacts of the reds in a Playwright JSON report.
 *
 * @param {any} report - `results.json`
 * @returns {Map<string, import("./digest-readers.mjs").Artefact>} Per red's `where` its page state and artefact paths
 */
function artefactsOf(report) {
  /** @type {Map<string, import("./digest-readers.mjs").Artefact>} */
  const found = new Map();
  const walk = (/** @type {any} */ suite, /** @type {string[]} */ titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (test.status !== "unexpected") continue;
        const attachments = (test.results ?? []).flatMap(
          (/** @type {any} */ r) => r.attachments ?? [],
        );
        const paths = attachments
          .map((/** @type {any} */ a) => a.path)
          .filter((/** @type {unknown} */ p) => typeof p === "string");
        const context = paths.find((/** @type {string} */ p) =>
          p.endsWith("error-context.md"),
        );
        found.set(
          [basename(spec.file ?? ""), ...titles, spec.title].join(" › "),
          {
            state: context ? pageState(context) : "page state not read",
            paths,
          },
        );
      }
    }
    for (const child of suite.suites ?? [])
      walk(child, [...titles, child.title]);
  };
  for (const file of report?.suites ?? []) walk(file, []);
  return found;
}

/** @type {import("./digest-readers.mjs").Reader} */
export const playwrightReader = {
  red(line) {
    const match = FAIL.exec(line);
    if (!match) return null;
    const file = basename(match[1] ?? "");
    return {
      file,
      name: (match[3] ?? "").split(" › "),
      at: `${file}:${match[2] ?? ""}`,
    };
  },
  kind: (text) =>
    // A setup error names what is missing, whatever the locator.
    kindOf(text) !== "setup" && /locator|getBy/i.test(text) ? "locator" : null,
  artefacts: artefactsOf,
};
