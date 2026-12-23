/**
 * What the caller of a remote run does once the verdict is home: whether the
 * runner tested the local content (its {@link TREE_FILE} against {@link worktreeTree}), and
 * then what a local run of the same kind would have left. A run whose policy keeps parts here
 * ran them beside it, and their exit code joins the verdict. The repo's rules then settle it
 * (`ask-rules.mjs`): their lines go on the run's `log.txt` and their stamp, with the runner's
 * parts and the local part's, into its `run.json` (`run-result.mjs`), as a run here leaves
 * them. Before it, the flaky tests the runner's isolated retry recorded go into this machine's ledger.
 */

import { appendFileSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { askSettle } from "./ask-rules.mjs";
import { adapterOf } from "../runner/adapters.mjs";
import { appendFlaky, ledgerPath } from "../runner/flaky-ledger.mjs";
import { readJsonObject } from "../runner/json-file.mjs";
import {
  CANCEL_EXIT,
  REMOTE_FAILED_EXIT,
  RUN_LEDGER_FILE,
  TREE_FILE,
  taskFolder,
} from "../runner/remote-result.mjs";
import { countsOf, readNotes, runResult, writeRunJson } from "../runner/run-result.mjs";
import { SLOT_WAIT_EXIT } from "../runner/run-limits.mjs";
import { worktreeTree } from "../runner/worktree-tree.mjs";

/** @typedef {import("../runner/run-format.mjs").Part} Part */
/** @typedef {import("../runner/run-format.mjs").PlanPart} PlanPart */
/** @typedef {import("../runner/run-format.mjs").RunPlan} RunPlan */

/**
 * Whether a run's exit is a red verdict: not green, no code of a run without a verdict, no signal.
 *
 * @param {number} code - The exit code
 * @returns {boolean} True when it ended red
 */
const isRed = (code) =>
  code !== 0 &&
  code <= 128 &&
  ![SLOT_WAIT_EXIT, REMOTE_FAILED_EXIT, CANCEL_EXIT].includes(code);

/** The run folder's folder the parts kept here note their parts and reports into. */
export const HERE_DIR = "here";

/**
 * Read a file of the run folder.
 *
 * @param {string} file - Its path
 * @returns {string} Its content, empty when it is missing
 */
function readOr(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * Move the flaky tests a remote run's isolated retry recorded on the runner into this machine's
 * ledger, each naming the local run folder. The file is then renamed, so nothing counts them again.
 *
 * @param {string} folder - The run folder that came home
 * @param {NodeJS.ProcessEnv} env - Environment (`DOP_CHECK_FLAKY_LEDGER`)
 * @returns {string} A line for the head when the ledger cannot be written, else empty
 */
function mergeRunLedger(folder, env) {
  const file = join(folder, RUN_LEDGER_FILE);
  const entries = readOr(file)
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [{ ...JSON.parse(line), run: folder }];
      } catch {
        return [];
      }
    });
  if (entries.length === 0) return "";
  const path = ledgerPath(env);
  try {
    appendFlaky(entries, { path });
    renameSync(file, `${file}.merged`);
    return "";
  } catch (error) {
    return `remote: the runner's flaky tests are not in ${path}: ${error instanceof Error ? error.message : String(error)}\n`;
  }
}

/**
 * The runner's parts as this machine records them: on RWX.
 *
 * @param {Record<string, any> | null} meta - The `run.json` that came home
 * @param {PlanPart | undefined} main - The part a runner's verdict stands for when it noted none
 * @param {number} code - The remote verdict
 * @param {string} folder - The folder that came home
 * @returns {Part[]} The parts
 */
function runnerParts(meta, main, code, folder) {
  const parts = Array.isArray(meta?.["parts"]) ? meta["parts"] : null;
  if (parts)
    return parts.map((/** @type {any} */ p) => ({ ...p, where: "rwx" }));
  if (!main) return [];
  // No verdict and no record: the run never started there, so nothing is red.
  if (!meta && code === REMOTE_FAILED_EXIT)
    return [{ name: main.name, where: "rwx", result: "not-run" }];
  return [
    {
      name: main.name,
      where: "rwx",
      result: code === 0 ? "green" : "red",
      // A body that leaves its own record leaves its own report beside it.
      ...(adapterOf(main.adapter).records ? (countsOf(folder) ?? {}) : {}),
    },
  ];
}

/**
 * The parts of a run that came home, each with where it ran: a part that left no record of its
 * own did not run.
 *
 * @param {{ plan: RunPlan, meta: Record<string, any> | null, sentCode: number, folder: string,
 *   here: readonly string[], beside: boolean }} run - The plan, the `run.json` that came home, the
 *   sent part's exit, the run folder, the parts kept here and whether they ran
 * @returns {{ remote: Part[], local: Part[] }} The parts sent and those kept here
 */
function partsHome({ plan, meta, sentCode, folder, here, beside }) {
  const sent = plan.takesParts
    ? plan.parts.filter((p) => !here.includes(p.name))
    : [];
  const ran = [
    ...runnerParts(
      meta,
      plan.parts.find((p) => adapterOf(p.adapter).mixes) ?? plan.parts[0],
      typeof meta?.["exit_code"] === "number" ? meta["exit_code"] : sentCode,
      folder,
    ),
    // The folder of a part's own task comes home beside the run's.
    ...sent
      .filter((p) => p.task)
      .flatMap((p) => {
        const own = taskFolder(folder, p.name, "run");
        const record = readJsonObject(join(own, "run.json"));
        return record
          ? runnerParts(record, p, Number(record["exit_code"]), own)
          : [];
      }),
  ];
  if (!plan.takesParts) return { remote: ran, local: [] };
  const noted = beside ? readNotes(join(folder, HERE_DIR)).parts : [];
  /** @type {(names: string[], from: Part[], where: "here" | "rwx") => Part[]} */
  const complete = (names, from, where) =>
    [
      ...from.filter((p) => names.includes(p.name)),
      ...names
        .filter((name) => !from.some((p) => p.name === name))
        .map((name) => ({ name, result: /** @type {const} */ ("not-run") })),
    ].map((p) => ({ ...p, where }));
  return {
    remote: complete(
      sent.map((p) => p.name),
      ran,
      "rwx",
    ),
    // A local part that never started (it got no workers in time) ran none of its parts.
    local: complete([...here], noted, "here"),
  };
}

/**
 * The verdict of a green run that sent parts: it holds only when every one of them ran there
 * green. A red one makes the run red; one that did not run there (a task that brought nothing home,
 * a part the runner noted none of) leaves it with no verdict. A runner that noted no parts at all is
 * taken at its code.
 *
 * @param {RunPlan} plan - The plan
 * @param {Part[]} remote - The parts sent
 * @param {boolean} noted - Whether the runner noted its parts
 * @returns {number} 0, 1 or {@link REMOTE_FAILED_EXIT}
 */
function codeOfGreen(plan, remote, noted) {
  if (!plan.takesParts) return 0;
  if (remote.some((p) => p.result === "red")) return 1;
  const apart = plan.parts.filter((p) => p.task).map((p) => p.name);
  return remote.some(
    (p) => p.result === "not-run" && (noted || apart.includes(p.name)),
  )
    ? REMOTE_FAILED_EXIT
    : 0;
}

/**
 * Settle a remote run that came home: its verdict, its record in `run.json`, and what the rules say
 * of it.
 *
 * @param {{ plan: RunPlan, rules: string[], code: number, folder: string, root: string,
 *   before: import("../runner/run-format.mjs").Checkout, env: NodeJS.ProcessEnv, localCode?: number,
 *   here?: readonly string[], beside?: boolean, address?: string | null,
 *   write?: (text: string) => void }} run - The run's plan and
 *   the rules' command, the sent part's own verdict and the folder that came home, the checkout and
 *   its state when the run was asked for, the exit code of the local part ({@link SLOT_WAIT_EXIT}
 *   when no workers freed), the parts kept here and whether they ran here (a clean commit's), the
 *   target it ran on, and where a failure of the rules is said
 * @returns {{ code: number, head: string, digest: string[] }} The exit code, the lines under the
 *   run's address and the rules' lines for the digest
 */
export function settleRemote({
  plan,
  rules,
  code: sentCode,
  folder,
  root,
  before,
  env,
  localCode = 0,
  here = [],
  beside = plan.takesParts && here.length > 0,
  address = null,
  write,
}) {
  const said = readOr(join(folder, "log.txt"));
  let head = plan.notices
    .filter((line) => said.includes(line))
    .map((line) => `${line}\n`)
    .join("");
  head += mergeRunLedger(folder, env);
  for (const part of plan.parts.filter((p) => p.task))
    head += mergeRunLedger(taskFolder(folder, part.name, "run"), env);
  const tested = readOr(join(folder, TREE_FILE)).trim();
  const local = worktreeTree(root);
  const same = tested !== "" && tested === local;
  if (!same && (tested !== "" || sentCode === 0))
    head += `remote: the runner tested another tree than the local one (runner ${tested || "none"}, local ${local ?? "none"})\n`;
  // The sent part's own failure stands. Over its green the local part decides, and a red local part
  // also decides where the sent part has no verdict.
  const cameHome = sentCode !== REMOTE_FAILED_EXIT;
  const localDecides =
    beside && (sentCode === 0 || (!cameHome && isRed(localCode)));
  const meta = readJsonObject(join(folder, "run.json"));
  const home = partsHome({ plan, meta, sentCode, folder, here, beside });
  let code = localDecides ? localCode : sentCode;
  if (code === 0)
    code = codeOfGreen(plan, home.remote, Array.isArray(meta?.["parts"]));
  const order = plan.parts.map((p) => p.name);
  const parts = [...home.remote, ...home.local].sort(
    (a, b) => order.indexOf(a.name) - order.indexOf(b.name),
  );
  const settled = askSettle(
    rules,
    {
      plan,
      root,
      folder,
      at: "target",
      code,
      parts,
      before,
      sameTree: same,
      otherTree: !same && (cameHome || tested !== ""),
      localWait: localDecides && localCode === SLOT_WAIT_EXIT,
      record: meta,
    },
    { env, ...(write ? { write } : {}) },
  );
  // Without the rules' word a green run has earned nothing.
  if (!settled && code === 0) code = REMOTE_FAILED_EXIT;
  if (settled && settled.log.length > 0)
    appendFileSync(join(folder, "log.txt"), `${settled.log.join("\n")}\n`);
  writeRunJson(
    folder,
    {
      ...runResult({
        place: { at: beside ? "split" : "rwx", address },
        parts,
        ...(settled?.stamp ? { stamp: settled.stamp } : {}),
      }),
      exit: code,
      commit: before.head,
      commit_short: before.head ? before.head.slice(0, 9) : null,
      runner_commit: meta?.["runner_commit"] ?? meta?.["commit"] ?? null,
    },
    meta ?? {},
  );
  return { code, head, digest: settled?.digest ?? [] };
}

/**
 * Settle a run whose body ended here: a body that reached its stamp noted it itself, and the rules
 * say why any other left none, on its log and in its `run.json`.
 *
 * @param {{ plan: RunPlan, rules: string[], code: number, folder: string, root: string,
 *   before: import("../runner/run-format.mjs").Checkout, env: NodeJS.ProcessEnv,
 *   write?: (text: string) => void }} run - The run, as {@link settleRemote} takes it
 * @returns {string[]} The rules' lines for the digest
 */
export function settleHere({
  plan,
  rules,
  code,
  folder,
  root,
  before,
  env,
  write,
}) {
  const record = readJsonObject(join(folder, "run.json"));
  const settled = askSettle(
    rules,
    {
      plan,
      root,
      folder,
      at: "here",
      code,
      parts: [],
      before,
      sameTree: true,
      otherTree: false,
      localWait: false,
      record,
    },
    { env, ...(write ? { write } : {}) },
  );
  if (!settled) return [];
  if (settled.log.length > 0)
    appendFileSync(join(folder, "log.txt"), `${settled.log.join("\n")}\n`);
  if (settled.stamp)
    writeRunJson(
      folder,
      record
        ? { stamp: settled.stamp }
        : {
            kind: plan.kind,
            exit_code: code,
            ...runResult({
              place: { at: "here" },
              parts: [],
              stamp: settled.stamp,
            }),
          },
    );
  return settled.digest;
}
