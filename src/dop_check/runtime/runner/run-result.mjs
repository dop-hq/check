import { join } from "node:path";
import { ADAPTERS } from "./adapters.mjs";
import { readJsonObject, writeWhole } from "./json-file.mjs";

/**
 * A run's result as `run.json` records it: where it ran, its parts and its stamp.
 * The verify body here notes its parts and stamp into {@link RESULT_FILE} as it goes and
 * `run-with-meta.mjs` folds them in; the settle of a remote run reads the runner's parts
 * from the `run.json` that came home, adds the notes of the parts kept here and writes
 * the record through the same {@link runResult}. The digest reads these fields, no log line.
 */

/** The run folder's file the verify body notes its parts and stamp into. */
export const RESULT_FILE = "result.json";

/** The run folder's file a body writes the scope of its run into. */
export const SCOPE_FILE = "scope.json";

/**
 * The scope a body wrote.
 *
 * @param {string} runDir - The run folder
 * @returns {Record<string, unknown> | null} The scope, null when the body wrote none
 */
export function readScope(runDir) {
  return readJsonObject(join(runDir, SCOPE_FILE));
}

/** @typedef {import("./run-format.mjs").Part} Part */
/**
 * A stamp as the rules word it, or why there is none.
 *
 * @typedef {Record<string, unknown>} Stamp
 */

/**
 * Where a run ran: here, on a target, or on one with a local part here.
 *
 * @typedef {{ at: "here" | "target" | "split", address?: string | null }} Place
 */

/**
 * Note one part of a run into its run folder's {@link RESULT_FILE}, in place of an earlier note of the same part.
 *
 * @param {string | null | undefined} runDir - The run folder, nothing noted without one
 * @param {Part} part - The part
 * @param {readonly string[]} [order] - The names of the parts in record order, else the order they are noted in
 */
export function notePart(runDir, part, order = []) {
  if (!runDir) return;
  const path = join(runDir, RESULT_FILE);
  const noted = readJsonObject(path) ?? {};
  const parts = Array.isArray(noted["parts"]) ? noted["parts"] : [];
  try {
    writeWhole(path, {
      ...noted,
      parts: [
        ...parts.filter((/** @type {Part} */ p) => p.name !== part.name),
        part,
      ].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)),
    });
  } catch {
    // a note not written leaves the part out of run.json, the run unchanged
  }
}

/**
 * Note a run's stamp into its run folder.
 *
 * @param {string | null | undefined} runDir - The run folder
 * @param {Stamp} stamp - The stamp, or why none
 */
export function noteStamp(runDir, stamp) {
  if (!runDir) return;
  const path = join(runDir, RESULT_FILE);
  try {
    writeWhole(path, { ...readJsonObject(path), stamp });
  } catch {
    // as notePart
  }
}

/**
 * What a call expected of its run, and how the run kept to it.
 *
 * @typedef {import("./run-intent.mjs").Intent & { check: import("./run-intent.mjs").IntentCheck }} HeldIntent
 */

/**
 * Note into a run folder how the run kept to its intent.
 *
 * @param {string | null | undefined} runDir - The run folder
 * @param {HeldIntent} intent - The intent and its check
 */
export function noteIntent(runDir, intent) {
  if (!runDir) return;
  const path = join(runDir, RESULT_FILE);
  try {
    writeWhole(path, { ...readJsonObject(path), intent });
  } catch {
    // as notePart
  }
}

/**
 * Note into a run folder why the run has no result that counts.
 *
 * @param {string | null | undefined} runDir - The run folder
 * @param {string} error - Why
 */
export function noteError(runDir, error) {
  if (!runDir) return;
  const path = join(runDir, RESULT_FILE);
  try {
    writeWhole(path, { ...readJsonObject(path), error });
  } catch {
    // as notePart
  }
}

/**
 * The fields of `run.json` that say what a run was for.
 *
 * @param {HeldIntent | undefined} intent - The noted intent, undefined for a call that said none
 * @returns {Record<string, unknown>} The fields
 */
export function intentFields(intent) {
  return {
    intent: intent?.name ?? "unknown",
    expect_red: intent?.expectRed ?? [],
    intent_check: intent?.check ?? {
      unexpected_green: [],
      unexpected_red: [],
    },
  };
}

/**
 * Bring the record of a run that ended here in line with what was noted after it was written: how it
 * kept to its intent, and an error that takes its result away.
 *
 * @param {string} folder - The run folder
 * @param {number} code - The exit code of the whole run
 */
export function settleRecord(folder, code) {
  const { intent, error } = readNotes(folder);
  const record = readJsonObject(join(folder, "run.json"));
  if (!record || (!intent && !error)) return;
  const holds = error ? null : (intent?.check.holds ?? null);
  const judged = ["passed", "failed"].includes(String(record["outcome"]));
  writeRunJson(folder, {
    ...(intent ? intentFields(intent) : {}),
    ...(error ? { outcome: "error", error } : {}),
    ...(holds !== null && judged
      ? { outcome: holds ? "passed" : "failed" }
      : {}),
    ...(error || holds !== null ? { exit_code: code } : {}),
  });
}

/**
 * What a run folder's notes hold.
 *
 * @param {string} runDir - The run folder
 * @returns {{ parts: Part[], stamp?: Stamp, intent?: HeldIntent, error?: string }} The noted parts, stamp,
 *   intent and error
 */
export function readNotes(runDir) {
  const noted = readJsonObject(join(runDir, RESULT_FILE)) ?? {};
  return {
    parts: Array.isArray(noted["parts"]) ? noted["parts"] : [],
    ...(noted["stamp"] ? { stamp: /** @type {Stamp} */ (noted["stamp"]) } : {}),
    ...(noted["intent"]
      ? { intent: /** @type {HeldIntent} */ (noted["intent"]) }
      : {}),
    ...(noted["error"] ? { error: String(noted["error"]) } : {}),
  };
}

/**
 * The record of a run's result, the same object for the same partial results here and on a target.
 *
 * @param {{ place: Place, parts: Part[], stamp?: Stamp }} result - Where it ran, its parts in record
 *   order with where each ran, its stamp
 * @returns {{ place: Place, parts: Part[], stamp?: Stamp }} The fields `run.json` carries
 */
export function runResult({ place, parts, stamp }) {
  return {
    place:
      place.at === "here"
        ? { at: "here" }
        : { ...place, address: place.address ?? null },
    parts,
    ...(stamp ? { stamp } : {}),
  };
}

/**
 * Merge fields into a run folder's `run.json`.
 *
 * @param {string} folder - The run folder
 * @param {Record<string, unknown>} fields - The fields
 * @param {Record<string, unknown>} [base] - The record to start from, else the folder's own
 */
export function writeRunJson(folder, fields, base) {
  const file = join(folder, "run.json");
  try {
    writeWhole(file, { ...(base ?? readJsonObject(file)), ...fields });
  } catch {
    // a record not written leaves the digest to the exit code
  }
}

/**
 * The tests a run folder's JSON report counts, whichever adapter's report it is.
 *
 * @param {string} runDir - The folder that holds `results.json`
 * @returns {{ passed: number, total: number } | null} The counts, null without a report
 */
export function countsOf(runDir) {
  const report = readJsonObject(join(runDir, "results.json"));
  if (!report) return null;
  for (const { tests } of Object.values(ADAPTERS)) {
    const counts = tests?.(report);
    if (counts) return counts;
  }
  return null;
}

/**
 * What the sent part of a run ran on.
 *
 * @param {Place | undefined} place - From `run.json`
 * @returns {string} The target's name, `target` where the record names none
 */
function targetName(place) {
  return (place && place.at !== "here" ? place.address : null) ?? "target";
}

/**
 * The digest's line of where a run ran.
 *
 * @param {Place} place - From `run.json`
 * @returns {string} `place: here`, `place: <target>`, `place: <target> + here`
 */
export function placeLine(place) {
  if (place.at === "here") return "place: here";
  return `place: ${targetName(place)}${place.at === "split" ? " + here" : ""}`;
}

/**
 * The digest's line of a run's parts.
 *
 * @param {Part[]} parts - From `run.json`
 * @param {Place} [place] - Where the run ran, from `run.json`
 * @returns {string} `parts: checks green (<target>) · tests 10/10 green (here) · …`
 */
export function partsLine(parts, place) {
  if (parts.length === 0) return "parts: none";
  return `parts: ${parts
    .map((p) => {
      const counts =
        typeof p.total === "number"
          ? ` ${String(p.passed ?? 0)}/${String(p.total)}`
          : "";
      const alone =
        p.retried && p.retried.length > 0
          ? `, ${String(p.retried.length)} ${p.retried.length === 1 ? "file" : "files"} green alone`
          : "";
      return `${p.name}${counts} ${p.result}${alone} (${p.where === "target" ? targetName(place) : "here"})`;
    })
    .join(" · ")}`;
}
