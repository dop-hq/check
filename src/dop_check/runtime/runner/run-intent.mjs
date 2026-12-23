/**
 * What a call says of the result it expects, and whether the run kept to it: a test written before
 * its code has to be red, and a red that was expected is told apart from one that was not.
 */

import { sameFile } from "./same-file.mjs";

/** @typedef {import("./adapters.mjs").Outcome} Outcome */
/** @typedef {import("./adapters.mjs").OutcomeTest} OutcomeTest */

/**
 * What a run is for: `red` wants every test it selects red, `regression` none beside those the call
 * names, `wip` says nothing of its tests.
 *
 * @typedef {"red" | "regression" | "wip"} IntentName
 */

/** @type {readonly string[]} */
const NAMES = ["red", "wip", "regression"];

/**
 * What a call expects.
 *
 * @typedef {object} Intent
 * @property {IntentName | null} name - What the run is for, null when the call names only its reds
 * @property {string[]} expectRed - The tests that have to be red, each `<part of a file>::<part of a name>`
 * @property {string[] | null} [files] - The files the run names, null when it does not
 */

/**
 * How a run kept to its intent, the tests by their id.
 *
 * @typedef {object} IntentCheck
 * @property {boolean | null} holds - Whether it did, null where the exit code of the tests decides
 * @property {string[]} expected_red - Red, as they had to be
 * @property {string[]} unexpected_red - Red, and nobody said so
 * @property {string[]} unexpected_green - Green, and had to be red
 * @property {string[]} unexpected_skip - Neither, and had to run
 * @property {string[]} missing - Named by the call, by a test or a file, and not in the run
 * @property {string[]} problems - What went wrong outside every test
 */

/** What cannot be read of an intent, in the words the caller sees. */
export class IntentError extends Error {}

/**
 * Read the intent among a call's arguments: `--intent red|wip|regression` and
 * `--expect-red "<file>::<title>"`, which may stand more than once.
 *
 * @param {readonly string[]} given - The arguments
 * @returns {{ intent: Intent | null, rest: string[] }} The intent, null when the call says none, and
 *   the other arguments
 * @throws {IntentError} When a flag has no value it can take
 */
export function readIntent(given) {
  /** @type {IntentName | null} */
  let name = null;
  /** @type {string[]} */
  const expectRed = [];
  /** @type {string[]} */
  const rest = [];
  for (let i = 0; i < given.length; i += 1) {
    const arg = given[i] ?? "";
    const [, flag, inline] =
      /^(--intent|--expect-red)(?:=(.*))?$/s.exec(arg) ?? [];
    if (flag === undefined) {
      rest.push(arg);
      continue;
    }
    const value = inline ?? given[(i += 1)] ?? "";
    if (flag === "--expect-red") {
      if (!/^.+::./s.test(value))
        throw new IntentError('--expect-red takes "<file>::<title>"');
      expectRed.push(value);
    } else {
      if (!NAMES.includes(value))
        throw new IntentError(`--intent takes ${NAMES.join(", ")}`);
      name = /** @type {IntentName} */ (value);
    }
  }
  return {
    intent:
      name === null && expectRed.length === 0 ? null : { name, expectRed },
    rest,
  };
}

/**
 * Check an intent a plan carries.
 *
 * @param {Intent} intent - The intent
 * @throws {Error} When it is none this version knows
 */
export function assertIntent(intent) {
  if (
    !(intent.name === null || NAMES.includes(intent.name)) ||
    !Array.isArray(intent.expectRed) ||
    !intent.expectRed.every((entry) => /^.+::./s.test(entry))
  )
    throw new Error(`no intent: ${JSON.stringify(intent)}`);
}

/**
 * Whether an intent decides how a run ends, in place of the exit code of its tests.
 *
 * @param {Intent} intent - The intent
 * @returns {boolean} True when it wants a test red
 */
export const decides = ({ name, expectRed }) =>
  name === "red" || expectRed.length > 0;

/** Whether a red stands for a whole file: it did not load, or failed outside its tests. */
const isWholeFile = (/** @type {OutcomeTest} */ test) =>
  test.id === `${test.file}::*`;

/**
 * The tests an entry of `--expect-red` names. Its title is part of a name, except where a test has
 * just that title: `adds` then leaves `adds twice` out.
 *
 * @param {string} entry - The entry
 * @param {readonly OutcomeTest[]} tests - The run's tests
 * @returns {OutcomeTest[]} Those it names
 */
function namedBy(entry, tests) {
  const [file = "", ...rest] = entry.split("::");
  const title = rest.join("::").replaceAll(" › ", " > ");
  const nameOf = (/** @type {OutcomeTest} */ test) =>
    test.id.slice(test.file.length + 2);
  const like = tests.filter(
    (test) =>
      !isWholeFile(test) &&
      test.file.includes(file) &&
      nameOf(test).includes(title),
  );
  const just = like.filter((test) => {
    const name = nameOf(test);
    return [name, name.replace(/ \[[^\]]*\]$/, "")].some(
      (said) => said === title || said.endsWith(` > ${title}`),
    );
  });
  return just.length > 0 ? just : like;
}

/**
 * The tests of a run that have to be red.
 *
 * @param {Intent} intent - What the call expects
 * @param {readonly OutcomeTest[]} tests - The run's tests
 * @returns {Set<OutcomeTest>} Those
 */
function wantedRed({ name, expectRed }, tests) {
  return new Set(
    name === "red"
      ? tests.filter((test) => !isWholeFile(test))
      : expectRed.flatMap((entry) => namedBy(entry, tests)),
  );
}

/**
 * What of a red run may run again alone: nothing where every test has to be red, and else no unit
 * with a test that has to be.
 *
 * @param {Intent} intent - What the call expects
 * @param {Outcome | null} outcome - How the run ended
 * @returns {Outcome | null} The outcome without them, null when nothing may
 */
export function retriable(intent, outcome) {
  if (!outcome || !decides(intent)) return outcome;
  if (intent.name === "red") return null;
  const wanted = wantedRed(intent, outcome.tests);
  const kept = new Set(
    [...wanted].filter((t) => t.status === "failed").map((t) => t.unit),
  );
  return {
    ...outcome,
    tests: outcome.tests.filter((test) => !kept.has(test.unit)),
  };
}

/**
 * Hold a run against its intent.
 *
 * @param {Intent} intent - What the call expects
 * @param {Outcome | null} outcome - How the run ended, null when it left nothing
 * @param {{ green?: readonly string[], error?: string | null }} [retried] - The units that were green
 *   alone, and why they do not count
 * @returns {IntentCheck} How it kept to it
 */
export function checkIntent(
  intent,
  outcome,
  { green = [], error = null } = {},
) {
  const tests = outcome?.tests ?? [];
  const wanted = wantedRed(intent, tests);
  /** @type {(from: (test: OutcomeTest) => boolean) => string[]} */
  const ids = (from) => tests.filter(from).map((test) => test.id);
  const lost = (/** @type {OutcomeTest} */ test) => !green.includes(test.unit);
  const check = {
    expected_red: ids((t) => wanted.has(t) && t.status === "failed"),
    unexpected_red: ids(
      (t) => !wanted.has(t) && t.status === "failed" && lost(t),
    ),
    unexpected_green: ids((t) => wanted.has(t) && t.status === "passed"),
    unexpected_skip: ids((t) =>
      wanted.has(t)
        ? ["skipped", "unreached"].includes(t.status)
        : t.status === "unreached" && lost(t),
    ),
    missing: [
      ...intent.expectRed.filter((entry) => namedBy(entry, tests).length === 0),
      ...(intent.name === "red" ? (intent.files ?? []) : []).filter(
        (file) => !tests.some((test) => sameFile(test.file, file)),
      ),
    ],
    problems: [
      ...(outcome
        ? [
            ...outcome.problems,
            ...(outcome.ended ? [] : ["the run did not end"]),
            ...(tests.length > 0 ? [] : ["no test ran"]),
          ]
        : ["the run left no outcome"]),
      ...(error ? [error] : []),
    ],
  };
  const { expected_red: _expected, ...against } = check;
  return {
    holds: decides(intent)
      ? Object.values(against).every((list) => list.length === 0)
      : null,
    ...check,
  };
}
