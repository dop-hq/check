#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { USAGE_EXIT } from "./ask-rules.mjs";
import { findProject } from "./find-project.mjs";
import { selectRelated } from "./select-related.mjs";
import { literally, piecesOf } from "../runner/playwright-args.mjs";
import { FORMAT_VERSION, readFormat } from "../runner/run-format.mjs";
import { IntentError, decides, readIntent } from "../runner/run-intent.mjs";

/**
 * The rules of a project that names none, for Vitest and Playwright, as a command like any project's
 * own:
 *
 *     node default-rules.mjs <project folder> <checkout root> plan <test|related|e2e> [args]
 *     node default-rules.mjs <project folder> <checkout root> settle
 *
 * No kind of theirs permits anything, so a run gets no stamp.
 */

/** @typedef {import("../runner/run-format.mjs").Plan} Plan */

/** The longest a run lives once it holds its workers; the wait for them is sized from it. */
const BUDGET_MS = 30 * 60_000;

/** Flags that would keep Vitest from ending. */
const ENDLESS = /^(?:--watch|-w|--ui|--standalone)(?:=(?!false$)|$)/;

/** Flags that have Playwright wait for a person. */
const WAITS = /^--(?:ui(?:-host|-port)?|debug)(?:=|$)/;

/** What Vitest's test files are called; a config that names others is not read. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * An answer in place of a run.
 *
 * @param {number} exit - The exit code
 * @param {string} said - What it says, on stderr for a call that cannot be read
 * @returns {Plan} The answer
 */
const answer = (exit, said) => ({
  version: FORMAT_VERSION,
  answer: {
    exit,
    out: exit === 0 ? `${said}\n` : "",
    err: exit === 0 ? "" : `dop check: ${said}\n`,
  },
});

/** Where the frameworks keep the script that starts them. */
const VITEST = "vitest/vitest.mjs";
const PLAYWRIGHT = "@playwright/test/cli.js";

/**
 * A framework's own script, where Node would find it from the project.
 *
 * @param {string} name - The script below `node_modules`
 * @param {{ folder: string, root: string }} places - The project's folder, and the checkout's root,
 *   above which nothing travels to a target
 * @returns {string | null} The script relative to the root, null when it is not installed there
 */
function scriptOf(name, { folder, root }) {
  for (let at = folder; ; at = dirname(at)) {
    const script = join(at, "node_modules", name);
    if (existsSync(script)) return relative(root, script);
    if (at === root || dirname(at) === at) return null;
  }
}

/** Vitest's flags whose next argument is their value; any other flag takes one only after `=`. */
const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--dir",
  "--environment",
  "--exclude",
  "--maxWorkers",
  "--outputFile",
  "--pool",
  "--project",
  "-r",
  "--reporter",
  "--retry",
  "--root",
  "--shard",
  "-t",
  "--testNamePattern",
  "--testTimeout",
]);

/** Flags that leave the selection of tests as it is. */
const SELECTS_NOTHING =
  /^--(?:reporter|outputFile|bail|silent|no-|coverage|maxWorkers|retry|testTimeout)/;

/**
 * The arguments of a call as Vitest reads them in the project's folder: a file named from the
 * caller's folder is named from there.
 *
 * @param {string[]} args - The arguments
 * @param {{ cwd: string, folder: string }} places - The caller's folder and the project's
 * @returns {{ flags: string[], files: string[], words: string[], narrowed: boolean }} The flags with
 *   their values, the files of the project, every other word (a filter for Vitest) as the caller
 *   wrote it, and whether a flag selects tests too
 */
function readArgs(args, { cwd, folder }) {
  /** @type {string[]} */
  const flags = [];
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const words = [];
  let narrowed = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg.startsWith("-")) {
      flags.push(arg);
      if (!SELECTS_NOTHING.test(arg)) narrowed = true;
      const value = args[i + 1];
      if (VALUE_FLAGS.has(arg) && value !== undefined) {
        flags.push(value);
        i += 1;
      }
      continue;
    }
    const file = resolve(cwd, arg);
    if (existsSync(file) && statSync(file).isFile())
      files.push(relative(folder, file).split(sep).join("/"));
    else words.push(arg);
  }
  return { flags, files, words, narrowed };
}

/**
 * A word of a `test` call as Vitest filters by it in the project's folder.
 *
 * @param {string} word - The word: a folder, or part of a path
 * @param {{ cwd: string, folder: string }} places - The caller's folder and the project's
 * @returns {string} The folder as the project names it, any other word as it is
 */
function asFilter(word, { cwd, folder }) {
  const path = resolve(cwd, word);
  return existsSync(path)
    ? relative(folder, path).split(sep).join("/") || word
    : word;
}

/**
 * A plan of these rules: what every kind of theirs shares.
 *
 * @param {Pick<import("../runner/run-format.mjs").RunPlan, "kind" | "call" | "argv" | "adapter" | "intent" | "serve" | "files" | "size" | "parts">} own -
 *   What this one says
 * @param {{ folder: string, root: string }} places - The project's folder and the checkout's root
 * @returns {Plan} The plan
 */
const planOf = (own, { folder, root }) => ({
  version: FORMAT_VERSION,
  label: own.kind,
  task: null,
  cwd: folder,
  project: relative(root, folder),
  sentArgv: own.argv,
  configured: false,
  wrap: { here: true, there: true },
  routeCount: own.size.count,
  shortCall: own.size.count !== null,
  budgetMs: BUDGET_MS,
  commit: null,
  fresh: false,
  takesParts: false,
  partsMayStay: false,
  lanes: {},
  notices: [],
  ...own,
});

/**
 * The arguments of an e2e call as Playwright reads them in the project's folder. It takes each word
 * that names tests as a regular expression over their absolute path, which is another on a target: a
 * file or folder there is becomes the pattern of its path in the checkout, any other word stays.
 *
 * @param {string[]} given - The arguments
 * @param {{ cwd: string, folder: string, root: string }} places - The caller's folder, the project's and
 *   the checkout's root
 * @returns {{ args: string[], files: string[] | null }} The arguments, and the files the call names,
 *   null when it selects otherwise
 */
function readE2eArgs(given, { cwd, folder, root }) {
  /** @type {string[]} */
  const files = [];
  let named = true;
  const args = piecesOf(given).flatMap(({ flag, words }) => {
    if (flag !== null) return words;
    const [word = ""] = words;
    const [, path = word, line = ""] =
      /^(.*?)(:\d+(?::\d+)?)$/.exec(word) ?? [];
    const full = resolve(cwd, path);
    if (!existsSync(full)) {
      named = false;
      return words;
    }
    const pattern = literally(`/${relative(root, full).split(sep).join("/")}`);
    if (!statSync(full).isFile()) {
      named = false;
      return [`${pattern}/.`];
    }
    files.push(relative(folder, full).split(sep).join("/"));
    return [`${pattern}$${line}`];
  });
  return {
    args,
    files: named && files.length > 0 ? [...new Set(files)] : null,
  };
}

/**
 * A call as these rules read it.
 *
 * @typedef {object} Call
 * @property {string} call - The call as its caller typed it
 * @property {import("../runner/run-intent.mjs").Intent | null} intent - What it expects of its result
 * @property {string[]} given - Its other arguments
 */

/**
 * Plan an e2e call.
 *
 * @param {Call} call - The call
 * @param {{ folder: string, root: string, cwd: string }} places - The project's folder, the checkout's
 *   root and the caller's folder
 * @returns {Plan} The plan
 */
function planE2e({ call, intent, given }, places) {
  const waits = given.find((arg) => WAITS.test(arg));
  if (waits)
    return answer(
      USAGE_EXIT,
      `${waits} waits for a person, and a run holds workers`,
    );
  const script = scriptOf(PLAYWRIGHT, places);
  if (script === null)
    return answer(
      USAGE_EXIT,
      `Playwright is not installed in ${places.folder}, and the project names no rules in dop-check.json`,
    );
  const { args, files } = readE2eArgs(given, places);
  return planOf(
    {
      kind: "e2e",
      call,
      argv: [script, "test", ...args],
      adapter: "playwright",
      intent,
      serve: findProject(places.folder).serve,
      files,
      size: {
        count: files?.length ?? null,
        wide: false,
        below: "e2e",
        small: "e2e:small",
        large: "e2e:large",
      },
      parts: [
        { name: "e2e", adapter: "playwright", lane: "e2e", certain: true },
      ],
    },
    places,
  );
}

/**
 * Plan a call.
 *
 * @param {string[]} call - The kind and its arguments
 * @param {{ folder: string, root: string, cwd: string }} places - The project's folder, the checkout's
 *   root and the caller's folder
 * @returns {Plan} The plan
 */
export function planCall([kind = "", ...args], places) {
  if (!["test", "related", "e2e"].includes(kind))
    return answer(
      USAGE_EXIT,
      `no kind «${kind}»; without rules of its own a project has test, related and e2e`,
    );
  try {
    const { intent, rest } = readIntent(args);
    const call = {
      call: ["dop check", kind, ...args].join(" "),
      intent,
      given: rest,
    };
    return kind === "e2e"
      ? planE2e(call, places)
      : planVitest(kind, call, places);
  } catch (error) {
    if (!(error instanceof IntentError)) throw error;
    return answer(USAGE_EXIT, error.message);
  }
}

/**
 * Plan a call for Vitest.
 *
 * @param {string} kind - `test` or `related`
 * @param {Call} call - The call
 * @param {{ folder: string, root: string, cwd: string }} places - The project's folder, the checkout's
 *   root and the caller's folder
 * @returns {Plan} The plan
 */
function planVitest(kind, { call, intent, given }, { folder, root, cwd }) {
  const endless = given.find((arg) => ENDLESS.test(arg));
  if (endless)
    return answer(USAGE_EXIT, `${endless} never ends, and a run holds workers`);
  const script = scriptOf(VITEST, { folder, root });
  if (script === null)
    return answer(
      USAGE_EXIT,
      `Vitest is not installed in ${folder}, and the project names no rules in dop-check.json`,
    );

  const { flags, files, words, narrowed } = readArgs(given, { cwd, folder });
  /** @type {string[]} */
  let vitest = [
    "run",
    ...flags,
    ...files,
    ...words.map((word) => asFilter(word, { cwd, folder })),
  ];
  const named =
    kind === "test" && files.length > 0 && words.length === 0 && !narrowed
      ? files
      : null;
  let notice = "";
  if (kind === "related") {
    if (words.length > 0)
      return answer(USAGE_EXIT, `related takes files; ${words[0]} is none`);
    const selected =
      files.length > 0
        ? { files, whole: null, base: null }
        : selectRelated({ folder, root });
    if (selected.whole !== null) {
      vitest = ["run", ...flags];
      notice = `related: the whole suite, ${selected.whole}`;
    } else if (selected.files.length === 0)
      return answer(
        // A run that has to show a red shows none by not running.
        intent && decides(intent) ? 1 : 0,
        `related: nothing a test could reach changed since ${selected.base ?? "the last commit"}; nothing ran`,
      );
    else
      vitest = [
        "related",
        "--run",
        "--passWithNoTests",
        ...flags,
        ...selected.files,
      ];
  }
  const count = named?.length ?? null;
  const argv = [script, ...vitest];
  if (notice) process.stderr.write(`${notice}\n`);
  return planOf(
    {
      kind,
      call,
      argv,
      adapter: "vitest",
      intent,
      files: named?.every((file) => TEST_FILE.test(file)) ? named : null,
      size: {
        count,
        wide: false,
        below: "default",
        small: `${kind}:small`,
        large: `${kind}:large`,
      },
      parts: [
        { name: "tests", adapter: "vitest", lane: "tests", certain: true },
      ],
    },
    { folder, root },
  );
}

/**
 * Settle a run: it permits nothing, and says when no test was reached.
 *
 * @param {import("../runner/run-format.mjs").Result} result - How it ended
 * @returns {import("../runner/run-format.mjs").Settlement} The settlement
 */
export function settleCall({ plan, code, record }) {
  const none = code === 0 && record?.["outcome"] === "no_tests";
  return {
    version: FORMAT_VERSION,
    stamp: null,
    log: [],
    digest: none
      ? [`${plan.kind}: no test reaches these files; nothing was tested`]
      : [],
  };
}

if (basename(process.argv[1] ?? "") === "default-rules.mjs") {
  const [folder = "", root = "", verb, ...call] = process.argv.slice(2);
  const said =
    verb === "settle"
      ? settleCall(readFormat(readFileSync(0, "utf8")))
      : planCall(call, { folder, root, cwd: process.cwd() });
  process.stdout.write(`${JSON.stringify(said)}\n`);
}
