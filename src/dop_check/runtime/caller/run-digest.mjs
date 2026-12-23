import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { countsOf, partsLine, placeLine } from "../runner/run-result.mjs";
import { runsDir } from "../runner/runs-dir.mjs";

/**
 * The digest of a call: the run's log stays in its run folder, and the call prints a short
 * handback of the reds instead of the log.
 */

/** Most red groups the printed handback lists; `handback.md` holds all. */
const MAX_GROUPS = 15;

/** Most lines of an assertion's diff the handback prints under its red. */
export const DETAIL_LINES = 12;

/** Age past which a light test run folder is pruned. */
export const TEST_RUN_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** A light test run folder: `<date>-<short sha>-test-<HHMM>`, a taken name with `-2`, `-3`. */
const TEST_RUN_FOLDER =
  /^\d{4}-\d{2}-\d{2}-(?:[0-9a-f]{7,40}|nosha)-test-\d{4}(?:-\d+)?$/;

/**
 * Remove the run folders of the kind `test` older than {@link TEST_RUN_MAX_AGE_MS}
 * (by their modified time). A build makes hundreds of them; the folders of a verify, an e2e,
 * a related run or the checks, and a build's own, never match the name and stay.
 * `makeRunFolder` calls it for a test run.
 *
 * @param {{ root: string, now?: Date }} options - The runs folder, the clock
 * @returns {string[]} The names removed
 */
export function pruneTestRuns({ root, now = new Date() }) {
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  /** @type {string[]} */
  const gone = [];
  for (const name of names) {
    if (!TEST_RUN_FOLDER.test(name)) continue;
    try {
      const folder = join(root, name);
      const st = statSync(folder);
      if (
        !st.isDirectory() ||
        now.getTime() - st.mtimeMs <= TEST_RUN_MAX_AGE_MS
      )
        continue;
      rmSync(folder, { recursive: true, force: true });
      gone.push(name);
    } catch {
      // a folder another run just removed
    }
  }
  return gone;
}

/**
 * One red of a log.
 *
 * @typedef {object} Red
 * @property {string} where - `<file> › <test name>`
 * @property {"assertion" | "locator" | "timeout" | "setup" | "lint" | "crash"} kind - What failed
 * @property {string} first - The first error line, the key of its group
 * @property {string} at - `path:line`, or an empty string
 * @property {string[]} detail - An assertion's diff lines after the first error line, up to {@link DETAIL_LINES}
 * @property {number} detailMore - Lines of that diff cut off
 */

/**
 * Create the run folder of one digest run: `<date>-<short sha>-verify` and
 * `<date>-<short sha>-full`, other kinds `<date>-<short sha>-<kind>-<HHMM>`; a name taken
 * gets a `-2`, `-3`.
 *
 * @param {{ kind: string, cwd: string, env: NodeJS.ProcessEnv, now?: Date }} options - The kind, where the run starts, the environment, the clock
 * @returns {string} The created folder
 */
export function makeRunFolder({ kind, cwd, env, now = new Date() }) {
  let sha = "nosha";
  try {
    sha = execFileSync("git", ["-C", cwd, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // a checkout without commits keeps `nosha`
  }
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const base = `${date}-${sha}-${kind}${kind === "verify" || kind === "full" ? "" : `-${pad(now.getHours())}${pad(now.getMinutes())}`}`;
  const root = runsDir(env);
  let folder = join(root, base);
  for (let n = 2; existsSync(folder); n += 1)
    folder = join(root, `${base}-${n}`);
  mkdirSync(folder, { recursive: true });
  if (kind === "test") pruneTestRuns({ root, now });
  return folder;
}

/**
 * What kind of failure an error text is.
 *
 * @param {string} text - The first error line and the lines after it
 * @param {boolean} browser - A Playwright red, where a locator names the failure
 * @returns {Red["kind"]} The kind
 */
function kindOf(text, browser) {
  if (
    /Cannot find module|Failed to resolve|SyntaxError|error TS\d+|ENOENT/.test(
      text,
    )
  )
    return "setup";
  if (browser && /locator|getBy/i.test(text)) return "locator";
  if (/timed out|Timeout:|exceeded/i.test(text)) return "timeout";
  if (/AssertionError|expect\(|expected /i.test(text)) return "assertion";
  if (/eslint|✖ \d+ problems?/i.test(text)) return "lint";
  return "crash";
}

/**
 * A Vitest failure line. The project badge before the file stands between pipes, or, in
 * colour, as a bare word set off by two spaces, which holds no `/` or `.` as a file does.
 */
const VITEST_FAIL =
  /^\s*FAIL\s+(?:\|[^|]*\|\s+|[^\s/.|]+(?: \([^)]*\))?\s{2,})?(\S.*?)\s*$/;
/** The task prefix turbo puts before each line of a task's output (`//:test: `). */
const TURBO_PREFIX = /^(?:\/\/|@[\w.-]+\/[\w.-]+):[\w:-]+: ?/;
/** The first line of a block that lists the tests an isolated retry passed. */
const FLAKY_HEADER = /^(?:e2e: )?(?:FLAKY|PASSED ON AN ISOLATED RETRY)/;
const PLAYWRIGHT_FAIL =
  /^\s*\d+\)\s+(?:\[[^\]]*\]\s+›\s+)?(\S+?):(\d+):\d+\s+›\s+(.*?)\s*─*\s*$/;
const LOCATION = /❯\s+(\S+?):(\d+)(?::\d+)?\s*$/;

/**
 * A log as the parsers read it: without colour codes and without turbo's task prefix, as a
 * verify's log carries both.
 *
 * @param {string} log - The run's output
 * @returns {string[]} Its lines
 */
function plainLines(log) {
  return stripVTControlCharacters(log)
    .split("\n")
    .map((line) => line.replace(TURBO_PREFIX, ""));
}

/**
 * The test files a log's Vitest `FAIL` lines name: the cheap read for a caller that wants no
 * block, no diff and no kind. Only a line holding `FAIL` leaves the raw scan, so a log of
 * tens of MB costs one split.
 *
 * @param {string[]} lines - The log's raw lines
 * @returns {string[]} The files, once each, as {@link parseReds} names them
 */
export function failedFiles(lines) {
  /** @type {Set<string>} */
  const files = new Set();
  for (const raw of lines) {
    if (!raw.includes("FAIL")) continue;
    const line = stripVTControlCharacters(raw).replace(TURBO_PREFIX, "");
    const match = VITEST_FAIL.exec(line);
    if (match)
      files.add(
        ((match[1] ?? "").split(" > ")[0] ?? "").replace(
          /\s+\[ [^\]]* \]$/,
          "",
        ),
      );
  }
  return [...files];
}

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
    (!(lines[at] ?? "").trim() || VITEST_FAIL.test(lines[at] ?? ""))
  )
    at += 1;
  /** @type {string[]} */
  const diff = [];
  for (let j = at + 1; j < lines.length; j += 1) {
    const line = lines[j] ?? "";
    if (/^\s*❯|^⎯/.test(line) || VITEST_FAIL.test(line)) break;
    if (line.trim()) diff.push(line.trimEnd());
  }
  return {
    detail: diff.slice(0, DETAIL_LINES),
    detailMore: Math.max(0, diff.length - DETAIL_LINES),
  };
}

/**
 * Read the reds of a run's log: Vitest `FAIL` blocks and Playwright list-reporter
 * failures. A test the log names twice (Vitest repeats its failures in a summary)
 * is one red.
 *
 * @param {string} log - The run's output
 * @returns {Red[]} The reds in log order
 */
export function parseReds(log) {
  const lines = plainLines(log);
  /** @type {Red[]} */
  const reds = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const vitest = VITEST_FAIL.exec(line);
    const pw = vitest ? null : PLAYWRIGHT_FAIL.exec(line);
    if (!vitest && !pw) continue;
    const parts = vitest ? (vitest[1] ?? "").split(" > ") : [];
    // A file that did not load is named twice: `a.test.ts [ a.test.ts ]`.
    const file = vitest
      ? (parts[0] ?? "").replace(/\s+\[ [^\]]* \]$/, "")
      : basename(pw?.[1] ?? "");
    const name = vitest ? parts.slice(1) : (pw?.[3] ?? "").split(" › ");
    const where = [file, ...name].join(" › ");
    if (seen.has(where)) continue;
    seen.add(where);
    const block = [];
    for (let j = i + 1; j < lines.length && block.length < 8; j += 1) {
      const next = lines[j] ?? "";
      // Reds with one error stand as several `FAIL` lines over one block.
      const head = VITEST_FAIL.test(next);
      if ((head && block.length > 0) || PLAYWRIGHT_FAIL.test(next)) break;
      if (!head && next.trim()) block.push(next.trim());
    }
    const first = block.find((l) => !l.startsWith("❯")) ?? "";
    const kind = kindOf(block.join("\n"), Boolean(pw));
    const where2 = LOCATION.exec(block.find((l) => LOCATION.test(l)) ?? "");
    reds.push({
      where,
      kind,
      first,
      at: pw
        ? `${file}:${pw[2] ?? ""}`
        : where2
          ? `${where2[1] ?? ""}:${where2[2] ?? ""}`
          : "",
      ...(vitest && kind === "assertion"
        ? diffAfter(lines, i + 1)
        : { detail: [], detailMore: 0 }),
    });
  }
  return reds;
}

/**
 * Reds that share their first error line are one group.
 *
 * @param {Red[]} reds - From {@link parseReds}
 * @returns {{ first: string, kind: Red["kind"], tests: Red[] }[]} The groups in order of their first red
 */
export function groupReds(reds) {
  /** @type {Map<string, { first: string, kind: Red["kind"], tests: Red[] }>} */
  const groups = new Map();
  for (const red of reds) {
    const group = groups.get(red.first);
    if (group) group.tests.push(red);
    else
      groups.set(red.first, { first: red.first, kind: red.kind, tests: [red] });
  }
  return [...groups.values()];
}

/**
 * What the run folder and the log say beside the reds: the verdict of
 * `run.json`, the tests that passed of those that ran, and per red of a
 * Playwright run its page state and artefact paths.
 *
 * @typedef {object} Facts
 * @property {string | null} outcome - `outcome` of `run.json` (`no_tests` is a filter that hit nothing)
 * @property {number | null} passed - Tests that passed
 * @property {number | null} total - Tests that ran
 * @property {Map<string, { state: string, paths: string[] }>} artefacts - Per red's `where`
 * @property {Red[]} [reds] - The reds a Vitest JSON report names, listed beside those of the log
 * @property {import("../runner/run-result.mjs").Place} [place] - Where the run ran, as `run.json` records it
 * @property {import("../runner/run-format.mjs").Part[]} [parts] - Its parts, as `run.json` records them
 */

/**
 * The text of a JSON file of the run folder.
 *
 * @param {string} folder - The run folder
 * @param {string} name - File name
 * @returns {any} The parsed JSON, null when it is missing or unreadable
 */
function readJson(folder, name) {
  try {
    return JSON.parse(readFileSync(join(folder, name), "utf8"));
  } catch {
    return null;
  }
}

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
 * @returns {Facts["artefacts"]} Per red's `where` its page state and artefact paths
 */
function playwrightArtefacts(report) {
  /** @type {Facts["artefacts"]} */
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

/**
 * The reds of a Vitest JSON report: each failed test, and each failed file with no failed test
 * (a file that did not load), its path relative to the worktree the run named.
 *
 * @param {any} report - `results.json`
 * @param {unknown} worktree - `worktree` of `run.json`
 * @returns {Red[]} The reds in report order
 */
function vitestReportReds(report, worktree) {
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
      kind: kindOf(text, false),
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

/**
 * Read the facts a run left beside its reds.
 *
 * @param {string} folder - The run folder
 * @param {string} log - The run's output, where the Vitest summary line is the fallback for the counts
 * @returns {Facts} The facts
 */
function readFacts(folder, log) {
  const meta = readJson(folder, "run.json");
  const results = readJson(folder, "results.json");
  const counts = countsOf(folder);
  let passed = counts?.passed ?? null;
  let total = counts?.total ?? null;
  /** @type {Facts["artefacts"]} */
  let artefacts = new Map();
  if (results?.stats && typeof results.stats.expected === "number")
    artefacts = playwrightArtefacts(results);
  else if (!counts) {
    const summary = [...log.matchAll(/^\s*Tests\s+(.*?)\((\d+)\)\s*$/gm)].at(
      -1,
    );
    if (summary) {
      total = Number(summary[2]);
      passed = Number(/(\d+) passed/.exec(summary[1] ?? "")?.[1] ?? 0);
    }
  }
  return {
    outcome: typeof meta?.outcome === "string" ? meta.outcome : null,
    passed,
    total,
    artefacts,
    reds: vitestReportReds(results, meta?.worktree),
    ...(meta?.place ? { place: meta.place } : {}),
    ...(Array.isArray(meta?.parts) ? { parts: meta.parts } : {}),
  };
}

/** The first log line that starts with a prefix. */
const lineWith = (/** @type {string} */ log, /** @type {RegExp} */ re) =>
  log
    .split("\n")
    .find((l) => re.test(l))
    ?.trim();

/**
 * Whether two spellings name one file: one source may spell more of its path than the other.
 *
 * @param {string} a - A file path
 * @param {string} b - Another
 * @returns {boolean} True when one ends in the other
 */
const sameFile = (a, b) =>
  a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/**
 * Whether two reds are one test, however each source spells the path through its groups. The
 * files count by their ends: a report names them absolutely, and a verify of a commit runs its
 * tests in another checkout than the one `run.json` names.
 *
 * @param {Red} a - A red of the log or of the report
 * @param {Red} b - Another
 * @returns {boolean} True for the same test of the same file
 */
function sameRed(a, b) {
  const [fileA = "", ...nameA] = a.where.replaceAll(" > ", " › ").split(" › ");
  const [fileB = "", ...nameB] = b.where.replaceAll(" > ", " › ").split(" › ");
  return nameA.join(" › ") === nameB.join(" › ") && sameFile(fileA, fileB);
}

/**
 * Every red of a run once: those of the log, then those only the report holds. A red both
 * name is the log's, which carries its diff and its line.
 *
 * @param {Red[]} parsed - From {@link parseReds}
 * @param {Red[]} reported - From the run's JSON report
 * @returns {Red[]} The union
 */
function allReds(parsed, reported) {
  return [
    ...parsed,
    ...reported.filter((red) => !parsed.some((known) => sameRed(known, red))),
  ];
}

/**
 * The tests a log lists as passed on an isolated retry.
 *
 * @param {string} log - The run's output
 * @returns {string[]} Their ids, each once, without the task a listed entry names
 */
function flakyIds(log) {
  /** @type {Set<string>} */
  const ids = new Set();
  let header = "";
  for (const line of plainLines(log)) {
    if (/^\S/.test(line)) header = line;
    else if (/^\s+- \S.*::/.test(line) && FLAKY_HEADER.test(header))
      ids.add(
        line
          .trim()
          .slice(2)
          .replace(/ \([A-Z]+-[\d.]+\)$/, ""),
      );
  }
  return [...ids];
}

/**
 * Whether a red is one of the flaky tests a run named: `file::a > b` for a
 * Vitest test or `spec::group > title` for a Playwright one, `file::*` for a
 * whole file.
 *
 * @param {Red} red - A parsed red
 * @param {string[]} flaky - The flaky ids the log printed
 * @returns {boolean} True when the red passed on its isolated retry
 */
function isFlaky(red, flaky) {
  const [file = "", ...parts] = red.where.split(" › ");
  const name = parts.join(" > ");
  return flaky.some((id) => {
    const [f = "", ...rest] = id.split("::");
    const n = rest.join("::");
    return sameFile(file, f) && (n === "*" || n === name);
  });
}

/**
 * The handback a digest run prints.
 *
 * @param {{ command: string, folder: string, session?: string, sha: string, code: number, wallMs: number, waitedMs: number, log: string, lines?: string[], all?: boolean, facts?: Facts }} run - The run; `lines` go under its result;
 *   `facts` default to what the run folder and the log say ({@link readFacts})
 * @returns {string} The handback
 */
export function digestText({
  command,
  folder,
  session = "none",
  sha,
  code,
  wallMs,
  waitedMs,
  log,
  lines = [],
  all = false,
  facts = readFacts(folder, log),
}) {
  const min = (/** @type {number} */ ms) => (ms / 60_000).toFixed(1);
  const seen = allReds(parseReds(log), facts.reds ?? []);
  // A flaky test failed in this run first: a report of another test is a fixture some test printed.
  const flaky = flakyIds(log).filter((id) =>
    seen.some((red) => isFlaky(red, [id])),
  );
  // A flaky test's first failure is in the log, but it is no red of the run.
  const reds = seen.filter((red) => !isFlaky(red, flaky));
  const groups = groupReds(reds);
  const counts =
    facts.total === null
      ? []
      : [`${String(facts.passed ?? 0)}/${String(facts.total)} passed`];
  const out = [
    `command: ${command}   run folder: ${folder}   session: ${session}   HEAD: ${sha}`,
  ];
  if (facts.place) out.push(placeLine(facts.place));
  // A run that records its parts counts its tests there, not on the result line.
  if (facts.parts) out.push(partsLine(facts.parts, facts.place));
  out.push(
    facts.parts
      ? `result: exit ${String(code)} · ${min(wallMs)} min · slot waited ${min(waitedMs)} min`
      : `result: exit ${String(code)}${facts.outcome ? ` · outcome ${facts.outcome}` : ""}${counts.map((c) => ` · ${c}`).join("")} · ${min(wallMs)} min · slot waited ${min(waitedMs)} min`,
  );
  out.push(...lines);
  for (const note of ["SUITE ERROR", "FLAKY LEDGER ERROR"]) {
    const found = lineWith(log, new RegExp(`^${note}`));
    if (found) out.push(found);
  }
  if (flaky.length > 0)
    out.push(
      `flaky: ${String(flaky.length)} passed on an isolated retry: ${flaky.join("; ")}`,
    );
  if (reds.length > 0)
    out.push(`reds: ${String(reds.length)} in ${String(groups.length)} groups`);
  else if (code !== 0)
    out.push(
      `reds: no red parsed (exit ${String(code)}), see ${join(folder, "log.txt")}`,
    );
  else out.push("reds: none");
  const shown = all ? groups : groups.slice(0, MAX_GROUPS);
  for (const group of shown) {
    const [head, ...rest] = group.tests;
    if (!head) continue;
    const art = facts.artefacts.get(head.where);
    out.push(
      `- ${group.kind} · ${head.where} — ${group.first}${head.at ? ` (${head.at})` : ""}${art ? ` · ${art.state} · ${art.paths.join(" ")}` : ""}`,
    );
    for (const line of head.detail) out.push(`    ${line}`);
    if (head.detailMore > 0)
      out.push(
        `    … ${String(head.detailMore)} more lines in ${join(folder, "log.txt")}`,
      );
    if (rest.length > 0)
      out.push(
        `  and ${String(rest.length)} more under the same line: ${rest.map((r) => r.where).join("; ")}`,
      );
  }
  if (shown.length < groups.length)
    out.push(
      `… ${String(groups.length - shown.length)} more groups in ${join(folder, "handback.md")}`,
    );
  return `${out.join("\n")}\n`;
}

/**
 * Write the run card and the full handback into the run folder.
 *
 * @param {string} folder - The run folder
 * @param {{ card: string, handback: string }} files - `run.txt` and `handback.md`
 */
export function leaveDigest(folder, { card, handback }) {
  writeFileSync(join(folder, "run.txt"), card);
  writeFileSync(join(folder, "handback.md"), handback);
}
