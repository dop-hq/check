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
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { READERS, redsOf } from "./digest-readers.mjs";
import { countsOf, partsLine, placeLine } from "../runner/run-result.mjs";
import { runsDir } from "../runner/runs-dir.mjs";
import { sameFile } from "../runner/same-file.mjs";

/**
 * The digest of a call: the run's log stays in its run folder, and the call prints a short
 * handback of the reds instead of the log.
 */

/** @typedef {import("./digest-readers.mjs").Red} Red */

/** Most red groups the printed handback lists; `handback.md` holds all. */
const MAX_GROUPS = 15;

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

/** The task prefix turbo puts before each line of a task's output (`//:test: `). */
const TURBO_PREFIX = /^(?:\/\/|@[\w.-]+\/[\w.-]+):[\w:-]+: ?/;
/** The first line of a block that lists the tests an isolated retry passed. */
const FLAKY_HEADER = /^(?:e2e: )?(?:FLAKY|PASSED ON AN ISOLATED RETRY)/;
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
 * Read the reds of a run's log, whichever framework wrote it.
 *
 * @param {string} log - The run's output
 * @returns {Red[]} The reds in log order
 */
export function parseReds(log) {
  return redsOf(plainLines(log));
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
 * `run.json`, the tests that passed of those that ran, and per red its page state and artefact paths.
 *
 * @typedef {object} Facts
 * @property {string | null} outcome - `outcome` of `run.json` (`no_tests` is a filter that hit nothing)
 * @property {number | null} passed - Tests that passed
 * @property {number | null} total - Tests that ran
 * @property {Map<string, import("./digest-readers.mjs").Artefact>} artefacts - Per red's `where`
 * @property {Red[]} [reds] - The reds a JSON report names, listed beside those of the log
 * @property {import("../runner/run-result.mjs").Place} [place] - Where the run ran, as `run.json` records it
 * @property {string} [intent] - What the run was for, `unknown` when the call named only its reds
 * @property {import("../runner/run-intent.mjs").IntentCheck} [check] - How it kept to that, for a call that
 *   said what it expects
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
 * Read the facts a run left beside its reds.
 *
 * @param {string} folder - The run folder
 * @param {string} log - The run's output, where a framework's summary is the fallback for the counts
 * @returns {Facts} The facts
 */
function readFacts(folder, log) {
  const meta = readJson(folder, "run.json");
  const results = readJson(folder, "results.json");
  const readers = Object.values(READERS);
  const counts =
    countsOf(folder) ??
    readers.map((r) => r.summary?.(log)).find(Boolean) ??
    null;
  return {
    outcome: typeof meta?.outcome === "string" ? meta.outcome : null,
    passed: counts?.passed ?? null,
    total: counts?.total ?? null,
    artefacts: new Map(
      readers.flatMap((r) => [...(r.artefacts?.(results, folder) ?? [])]),
    ),
    reds: readers.flatMap((r) => r.reds?.(results, meta?.worktree) ?? []),
    ...(meta?.place ? { place: meta.place } : {}),
    ...(Array.isArray(meta?.parts) ? { parts: meta.parts } : {}),
    ...(meta?.intent_check?.holds === undefined
      ? {}
      : { intent: String(meta.intent), check: meta.intent_check }),
  };
}

/** The first log line that starts with a prefix. */
const lineWith = (/** @type {string} */ log, /** @type {RegExp} */ re) =>
  log
    .split("\n")
    .find((l) => re.test(l))
    ?.trim();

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
 * Whether a red of a log is a test another source names.
 *
 * @param {Red} red - The red
 * @param {string} file - The test's file
 * @param {string} name - Its groups and title; without the project the red ran in it means any
 * @returns {boolean} True when it is
 */
function isTest(red, file, name) {
  const [ownFile = "", ...rest] = red.where.split(" › ");
  const project = red.project ? ` [${red.project}]` : "";
  const plain = (/** @type {string} */ text) => {
    const said = text.replaceAll(" > ", " › ");
    return project && said.endsWith(project)
      ? said.slice(0, -project.length)
      : said;
  };
  const own = plain(rest.join(" › "));
  const other = plain(name);
  return (
    sameFile(ownFile, file) &&
    (own === other || (Boolean(red.steps) && own.startsWith(`${other} › `)))
  );
}

/**
 * What a run left of a red.
 *
 * @param {Facts["artefacts"]} artefacts - What it left, by test
 * @param {Red} red - The red
 * @returns {import("./digest-readers.mjs").Artefact | undefined} Its state and files, undefined for none
 */
function artefactOf(artefacts, red) {
  return (
    artefacts.get(red.where) ??
    [...artefacts].find(([where]) => {
      const [file = "", ...name] = where.split(" › ");
      return isTest(red, file, name.join(" › "));
    })?.[1]
  );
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
 * Whether a red is one of the tests a run named: `file::group > title`, `file::*` for a whole file.
 *
 * @param {Red} red - A parsed red
 * @param {string[]} ids - The ids the run named
 * @returns {boolean} True when one of them is the red's
 */
function isNamed(red, ids) {
  return ids.some((id) => {
    const [file = "", ...rest] = id.split("::");
    const name = rest.join("::");
    return name === "*"
      ? sameFile(red.where.split(" › ")[0] ?? "", file)
      : isTest(red, file, name);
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
    seen.some((red) => isNamed(red, [id])),
  );
  // A flaky test's first failure is in the log, but it is no red of the run.
  const lasting = seen.filter((red) => !isNamed(red, flaky));
  const { check } = facts;
  const wanted = lasting.filter((red) =>
    isNamed(red, check?.expected_red ?? []),
  );
  const reds = lasting.filter((red) => !wanted.includes(red));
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
      ? `result: exit ${String(code)}${facts.outcome === "error" ? " · outcome error" : ""} · ${min(wallMs)} min · slot waited ${min(waitedMs)} min`
      : `result: exit ${String(code)}${facts.outcome ? ` · outcome ${facts.outcome}` : ""}${counts.map((c) => ` · ${c}`).join("")} · ${min(wallMs)} min · slot waited ${min(waitedMs)} min`,
  );
  out.push(...lines);
  if (check) out.push(...intentLines(facts.intent ?? "unknown", check, all));
  for (const note of ["SUITE ERROR", "SERVE ERROR", "FLAKY LEDGER ERROR"]) {
    const found = lineWith(log, new RegExp(`^${note}`));
    if (found) out.push(found);
  }
  if (flaky.length > 0)
    out.push(
      `flaky: ${String(flaky.length)} passed on an isolated retry: ${flaky.join("; ")}`,
    );
  if (reds.length > 0)
    out.push(`reds: ${String(reds.length)} in ${String(groups.length)} groups`);
  // An intent that was not met says itself what is wrong.
  else if (code !== 0 && check?.holds !== false)
    out.push(
      `reds: no red parsed (exit ${String(code)}), see ${join(folder, "log.txt")}`,
    );
  else out.push("reds: none");
  out.push(...groupLines(groups, { facts, folder, all }));
  if (wanted.length > 0) {
    const asWanted = groupReds(wanted);
    out.push(
      `red as expected: ${String(wanted.length)} in ${String(asWanted.length)} groups`,
      ...groupLines(asWanted, { facts, folder, all }),
    );
  }
  return `${out.join("\n")}\n`;
}

/**
 * What a digest says of a run's intent.
 *
 * @param {string} intent - What the run was for
 * @param {import("../runner/run-intent.mjs").IntentCheck} check - How it kept to that
 * @param {boolean} all - Whether every test is named, however many
 * @returns {string[]} The lines
 */
function intentLines(intent, check, all) {
  const named = (/** @type {string} */ what, /** @type {string[]} */ ids) =>
    ids.length === 0
      ? []
      : [
          `${what}: ${String(ids.length)}: ${(all ? ids : ids.slice(0, MAX_GROUPS)).join("; ")}${all || ids.length <= MAX_GROUPS ? "" : "; …"}`,
        ];
  const kept =
    check.holds === null ? "" : check.holds ? " · met" : " · not met";
  return [
    `intent: ${intent}${kept}`,
    ...named("green, expected red", check.unexpected_green),
    ...(check.holds === null
      ? []
      : [
          ...named("did not run", check.unexpected_skip),
          ...named("not in the run", check.missing),
          ...named("broken", check.problems),
        ]),
  ];
}

/**
 * The groups of a digest's reds, each by its first.
 *
 * @param {ReturnType<typeof groupReds>} groups - The groups
 * @param {{ facts: Facts, folder: string, all: boolean }} run - What the run left, its folder, and
 *   whether every group is listed
 * @returns {string[]} The lines
 */
function groupLines(groups, { facts, folder, all }) {
  /** @type {string[]} */
  const out = [];
  const shown = all ? groups : groups.slice(0, MAX_GROUPS);
  for (const group of shown) {
    const [head, ...rest] = group.tests;
    if (!head) continue;
    const art = artefactOf(facts.artefacts, head);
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
  return out;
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
