import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { devNull } from "node:os";
import { basename, join, relative, sep } from "node:path";
import process from "node:process";
import { aroundOf, bodyArgs, bodySpec } from "./body-command.mjs";
import { snapshot } from "./checkout-state.mjs";
import { ADAPTERS, adapterOf } from "../runner/adapters.mjs";
import { LANES_ENV } from "../runner/file-feed.mjs";
import { findMachinePath, machinePlaces } from "./find-machine-path.mjs";
import {
  bodyStart,
  burstKey,
  keepRemote,
  yardstick,
} from "../runner/burst-progress.mjs";
import { TIMES_ENV, packTimes } from "../runner/file-times.mjs";
import { packScript, packText } from "../runner/pack-argument.mjs";
import { withParts } from "./parts-argument.mjs";
import {
  countedParts,
  plannedLanes,
  writePlannedLanes,
} from "./plan-lanes.mjs";
import { burstSync, runBurst, shellQuote } from "./start-burst.mjs";
import { makeRunFolder } from "./run-digest.mjs";
import { retriedCommand } from "../runner/retry.mjs";
import { loadHistory } from "../runner/run-progress.mjs";
import { defaultWorkers } from "./default-workers.mjs";
import { HERE_DIR, settleHere, settleRemote } from "./run-remote-settle.mjs";
import {
  REMOTE_FAILED_EXIT,
  TREE_FILE,
  taskFolder,
} from "../runner/remote-result.mjs";
import { runSize } from "./run-size.mjs";
import { RUNNER_DIR, shipRunner } from "./ship-runner.mjs";
import { OUTPUT_TEED_ENV, stdioFdsOf } from "../runner/output-teed.mjs";
import {
  SLOT_HELD_ENV,
  heavyWaitMs,
  SHORT_WAIT_MS,
} from "../runner/run-limits.mjs";
import { handBack } from "./hand-back.mjs";

/** @typedef {import("../runner/run-format.mjs").PlanPart} PlanPart */

const LOCAL_LOG = "local.txt";

/** The history key's target of a run pushed from the queue, whose target is not known here. */
const PUSHED_TARGET = "remote";

const LOCAL_PART_LINE = "── local part ──";

/**
 * The workers and the places of a run's parts, as `dop-burst`'s policy names them.
 *
 * @param {string} root - Repo root
 * @param {NodeJS.ProcessEnv} env - Environment
 * @returns {{ workers: import("./default-workers.mjs").Workers, parts: Record<string, string> }} The
 *   policy's values, the defaults for those it does not name
 */
function readBurstPolicy(root, env) {
  const fallback = defaultWorkers();
  const r = burstSync(["--policy-show", "--json"], { cwd: root, env });
  try {
    if (r.code !== 0) throw new Error(r.stderr);
    const data = JSON.parse(r.stdout);
    const small = data.small_below ?? {};
    const named = Object.entries(data.workers ?? {})
      .map(([key, need]) => [key, Number(need)])
      .filter(([, need]) => need);
    return {
      workers: {
        budget: Number(data.local_workers) || fallback.budget,
        smallLeast: Number(data.small_least) || fallback.smallLeast,
        smallBelow: Number(small.default) || fallback.smallBelow,
        smallBelowE2e: Number(small.e2e) || fallback.smallBelowE2e,
        need: { ...fallback.need, ...Object.fromEntries(named) },
      },
      parts: data.parts && typeof data.parts === "object" ? data.parts : {},
    };
  } catch {
    return { workers: fallback, parts: {} };
  }
}

/** What readies a target for the frameworks. @returns {string[]} One shell command each */
const preparations = () =>
  Object.values(ADAPTERS).flatMap(({ prepare }) => prepare ?? []);

/**
 * The command of a run dop-burst may push to a target while it waits: it sends this argv as it is,
 * so each of this machine's two paths has a fallback the target has, in its workspace root.
 * Where the script is missing this is the target, which unpacks its own ({@link shipRunner}) and is
 * readied for the frameworks.
 *
 * @param {string} node - This machine's Node
 * @param {string} script - This machine's `run-burst-body.mjs`
 * @returns {string} The shell script
 */
export function pushableBodyScript(node, script) {
  const { dir, unpack } = shipRunner();
  return `n=${shellQuote(node)}; [ -x "$n" ] || n=node; s=${shellQuote(script)}; [ -f "$s" ] || { ${unpack}; s=${dir}/run-burst-body.mjs; ${preparations().join("; ")}; }; exec "$n" "$s"`;
}

/** The variable a run's script travels in, so `dop-burst` shows one short line for the run. */
const SCRIPT_ENV = "DOP_CHECK_SCRIPT";

/**
 * A shell script as `dop-burst` takes a command.
 *
 * @param {string} script - The script
 * @returns {{ env: string[], command: string[] }} Its `--env` flag and the command that runs it
 */
function asCommand(script) {
  return {
    env: ["--env", `${SCRIPT_ENV}=${script}`],
    command: ["bash", "-c", `eval "$${SCRIPT_ENV}"`],
  };
}

/** The run folder's file that takes the output of a run until its log comes home. */
const STREAM_FILE = "stream.txt";

/**
 * Settle the output a call with a digest held back: where a log came home it says the same, and
 * where none did it is the log.
 *
 * @param {string} folder - The run folder
 */
function settleStream(folder) {
  const stream = join(folder, STREAM_FILE);
  if (!existsSync(stream)) return;
  const log = join(folder, "log.txt");
  if (existsSync(log) || statSync(stream).size === 0) rmSync(stream);
  else renameSync(stream, log);
}

/**
 * The command of a body on a target, whose workspace holds the repo's files and none of this
 * machine's paths. It starts in the plan's project folder.
 *
 * @param {string[]} argv - The plan's `sentArgv`, its script relative to the root
 * @param {{ root: string } & Pick<import("../runner/run-format.mjs").RunPlan, "project" | "adapter" | "configured" | "intent" | "serve" | "files">} call -
 *   The repo root, the project folder in it, and the framework the script is: its reds are then
 *   retried and held against the call's intent there, with their server beside them
 * @returns {string[]} The command
 */
function remoteBody(
  [script = "", ...args],
  { root, project, adapter, configured, ...plan },
) {
  const argv = [
    relative(project, script),
    ...args.map((a) =>
      a.startsWith(`${root}${sep}`) ? relative(join(root, project), a) : a,
    ),
  ];
  return [
    "node",
    ...(adapter
      ? retriedCommand(adapter, argv, {
          configured,
          dir: shipRunner().dir,
          ...aroundOf(plan),
        })
      : argv),
  ];
}

/**
 * The script a target runs: it notes the tree it tests, then runs the body with its progress and,
 * where the body leaves no record of its own, in the wrapper that does.
 *
 * @param {{ kind: string, project: string, adapter: string | null, body: string[], wrap: boolean, lanes: Record<string, string>,
 *   past: import("../runner/burst-progress.mjs").Yardstick | null, expect: string[] }} call - The run's kind,
 *   the folder it starts in, its command, whether it is wrapped, the lanes of its projects, the run it is measured against and
 *   the progress parts it is sure to count
 * @returns {string} The packed script
 */
function remoteBurstCmd({
  kind,
  project,
  adapter,
  body,
  wrap,
  lanes,
  past,
  expect,
}) {
  const { dir, unpack } = shipRunner();
  const quoted = body.map(shellQuote).join(" ");
  const outDir = '"$DOP_BURST_ARTIFACTS"';
  const bodyCmd = wrap
    ? `node ${dir}/run-with-meta.mjs --dir ${outDir} --kind ${kind}${adapter ? ` --adapter ${adapter}` : ""} -- ${quoted}`
    : quoted;
  const script = [
    `mkdir -p ${outDir}`,
    `git add -A`,
    `{ GIT_INDEX_FILE=${outDir}/.tree-idx git add -A -- . ':!.rwx' && GIT_INDEX_FILE=${outDir}/.tree-idx git write-tree > ${outDir}/${TREE_FILE}; } || true`,
    `rm -f ${outDir}/.tree-idx`,
    unpack,
    ...preparations(),
    ...(project
      ? [`cd ${shellQuote(project)} || exit ${String(REMOTE_FAILED_EXIT)}`]
      : []),
    // dop-burst writes the output to log.txt itself: a body told so appends no copy of its own.
    `DOP_CHECK_RUN_DIR=${outDir} ${OUTPUT_TEED_ENV}=${outDir}/log.txt DOP_CHECK_FLAKY_LEDGER=${outDir}/flaky-ledger.jsonl DOP_CHECK_SLOT_HELD=1 DOP_CHECK_NO_STAMP=1 DOP_BURST=0 ${LANES_ENV}=${shellQuote(JSON.stringify(lanes))} node ${dir}/run-burst-progress.mjs --keep ${outDir} --past ${shellQuote(JSON.stringify(past))} --expect ${expect.join(",")} -- ${bodyCmd}`,
  ].join("; ");
  return packScript(script);
}

/**
 * The environment a run's parts need where they run, as `dop-burst` takes it.
 *
 * @param {readonly PlanPart[]} parts - The parts
 * @returns {string[]} `--env <name>=<value>` for each
 */
function envArgs(parts) {
  return parts.flatMap((p) =>
    Object.entries(p.env ?? {}).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
  );
}

function joinLocalLog(/** @type {string} */ folder) {
  const file = join(folder, LOCAL_LOG);
  if (!existsSync(file)) return;
  appendFileSync(
    join(folder, "log.txt"),
    `${LOCAL_PART_LINE}\n${readFileSync(file, "utf8")}`,
  );
  rmSync(file, { force: true });
}

/**
 * Where `dop-burst` sends a call.
 *
 * @typedef {{ place: string, reason: string, target: string | null, profile: string | null }} Decision
 */

/**
 * Ask `dop-burst` where a call runs, before it starts: the split of its parts and its route line
 * follow the answer.
 *
 * @param {string[]} args - The call's own arguments
 * @param {{ cwd: string, env: NodeJS.ProcessEnv }} options - The repo root and the environment
 * @returns {Decision} The decision, a run here when it gives none
 */
function askRoute(args, options) {
  const dry = burstSync(
    ["--dry-run", "--json", ...args, "--", "true"],
    options,
  );
  try {
    if (dry.code === 0) {
      const parsed = JSON.parse(dry.stdout);
      return {
        place: String(parsed.place || "local"),
        reason: String(parsed.reason || ""),
        target: parsed.target ?? null,
        profile: parsed.profile ?? null,
      };
    }
  } catch {
    // No answer it can read: here.
  }
  return {
    place: "local",
    reason: "fallback local",
    target: null,
    profile: null,
  };
}

/**
 * Split a plan's parts between a target and this machine.
 *
 * @param {import("../runner/run-format.mjs").RunPlan} plan - The plan
 * @param {Record<string, string>} places - Where the policy keeps parts, by `<kind>:<part>`
 * @returns {{ here: PlanPart[], main: PlanPart[], apart: PlanPart[] }} The parts kept here, those of the
 *   target's first task and those with a task of their own there
 */
function splitParts(plan, places) {
  const here = plan.partsMayStay
    ? plan.parts.filter((p) =>
        ["local", "here"].includes(places[`${plan.kind}:${p.name}`] ?? ""),
      )
    : [];
  const sent = plan.parts.filter((p) => !here.includes(p));
  // A part the run leaves out gets no task: the run's body notes it as skipped.
  const apart = sent.filter((p) => p.task && p.skip === undefined);
  return { here, main: sent.filter((p) => !apart.includes(p)), apart };
}

/**
 * Run a planned call through `dop-burst`: on a target, on a target with the parts the policy keeps
 * here beside it, or here.
 *
 * @param {object} call - Run context from `runEntry`
 * @param {import("../runner/run-format.mjs").RunPlan} call.plan - What it runs
 * @param {string[]} call.rules - The command of the repo's rules, which settle the run
 * @param {boolean} call.digest - Whether `--digest` was requested
 * @param {boolean} call.ignoreSlots - Whether `--ignore-slots` was requested
 * @param {boolean} call.fresh - Whether `--fresh` was requested
 * @param {string} call.root - Repo root
 * @param {NodeJS.ProcessEnv} call.env - Environment
 * @param {(text: string) => void} call.out - Stdout writer
 * @param {(text: string) => void} call.write - Stderr writer
 * @param {number} call.asked - Start timestamp in ms
 * @returns {Promise<number>} Exit code
 */
export async function runPlan({
  plan,
  rules,
  digest,
  ignoreSlots,
  fresh,
  root,
  env,
  out,
  write,
  asked,
}) {
  const { kind } = plan;
  const pol = readBurstPolicy(root, env);
  const sized = runSize(plan.size, pol.workers);
  const nested = Boolean(env[SLOT_HELD_ENV]);
  const waitMs = plan.shortCall ? SHORT_WAIT_MS : heavyWaitMs(plan.budgetMs);
  const sizeArgs = [
    "--workers",
    String(sized.need),
    "--min-workers",
    String(pol.workers.smallLeast),
    "--wait-timeout-min",
    String(Math.max(1, Math.ceil(waitMs / 60_000))),
  ];
  const localOnly = nested || plan.sentArgv === null;
  const commonArgs = [
    "--route",
    kind,
    "--label",
    plan.label,
    ...sizeArgs,
    ...(plan.routeCount !== null
      ? ["--files-count", String(plan.routeCount)]
      : []),
    ...(plan.task ? ["--task-id", plan.task] : []),
    ...(plan.commit !== null ? ["--commit-run"] : []),
    ...(ignoreSlots || nested ? ["--ignore-slots"] : []),
    ...(fresh || plan.fresh ? ["--fresh"] : []),
  ];

  const decision = askRoute(
    [...(localOnly ? ["--local"] : []), ...commonArgs],
    { cwd: root, env },
  );
  const isRemote = decision.place === "remote";
  const dest = isRemote ? decision.target || "remote" : "local";
  write(`run: ${kind} → ${dest} (${decision.reason})\n`);

  const folder =
    digest || isRemote ? makeRunFolder({ kind, cwd: plan.cwd, env }) : null;
  const context = {
    plan,
    rules,
    digest,
    root,
    env,
    out,
    write,
    asked,
    pol,
    sized,
    sizeArgs,
    commonArgs,
    localOnly,
    nested,
    bodyAt: Date.now(),
    history: loadHistory(env),
    route: { to: dest, why: decision.reason, profile: decision.profile ?? "" },
    // The parts of one call are one run to whoever looks at dop-burst's list.
    groupEnv: {
      ...env,
      ...(folder && !env["DOP_BURST_GROUP"]
        ? { DOP_BURST_GROUP: basename(folder) }
        : {}),
    },
  };
  return isRemote && folder
    ? runThere({ ...context, folder, dest, target: decision.target })
    : runHere({ ...context, folder });
}

/**
 * What both ways of a run share.
 *
 * @typedef {{ plan: import("../runner/run-format.mjs").RunPlan, rules: string[], digest: boolean, root: string,
 *   env: NodeJS.ProcessEnv, out: (text: string) => void, write: (text: string) => void, asked: number,
 *   pol: ReturnType<typeof readBurstPolicy>, sized: ReturnType<typeof runSize>, sizeArgs: string[],
 *   commonArgs: string[], localOnly: boolean, nested: boolean, bodyAt: number,
 *   history: ReturnType<typeof loadHistory>, route: import("./hand-back.mjs").Route,
 *   groupEnv: NodeJS.ProcessEnv }} Context
 */

/**
 * Run a call on a target, the parts the policy keeps here beside it for a clean commit, and settle
 * what came home.
 *
 * @param {Context & { folder: string, dest: string, target: string | null }} call - The call, its run
 *   folder and where it goes
 * @returns {Promise<number>} Exit code
 */
async function runThere(call) {
  const { plan, root, env, write, history, folder, dest, target } = call;
  const sentArgv = plan.sentArgv ?? plan.argv;
  const before = snapshot(root);
  const { here, main, apart } = splitParts(plan, call.pol.parts);
  const counted = main.filter((p) => !p.task);
  const beside = here.length > 0 && before.clean && before.head !== null;
  const argvOf = (/** @type {PlanPart[]} */ parts) =>
    plan.takesParts
      ? withParts(
          sentArgv,
          parts.map((p) => p.name),
        )
      : sentArgv;
  const body =
    main.length > 0 ? remoteBody(argvOf(main), { ...plan, root }) : null;
  const tasks = apart.map((part) => ({
    part,
    label: `${plan.label}-${part.name}`,
    body: remoteBody(argvOf([part]), { ...plan, root, adapter: null }),
  }));

  const leaked = findMachinePath(
    [...(body ?? []), ...tasks.flatMap((t) => t.body)],
    machinePlaces(root, env),
  );
  if (leaked !== null) {
    write(
      `remote: not sent, the command names a path only this machine has: ${leaked}\n`,
    );
    return REMOTE_FAILED_EXIT;
  }

  const past = (
    /** @type {string} */ label,
    /** @type {readonly PlanPart[]} */ parts,
    /** @type {string | null} */ on = dest,
  ) =>
    yardstick(history, label, on, plan.takesParts ? countedParts(parts) : null);
  const mainPast = past(plan.label, counted);
  const localPast = beside ? past(plan.label, here, null) : null;
  const [firstTask] = tasks;
  writePlannedLanes(
    folder,
    plannedLanes({
      parts: plan.parts,
      here: beside ? here : null,
      there: counted,
      apart,
      pasts: {
        main: mainPast,
        here: localPast,
        apart: firstTask ? past(firstTask.label, [firstTask.part]) : null,
      },
    }),
  );
  const command = (
    /** @type {string} */ kind,
    /** @type {string[]} */ ran,
    /** @type {{ adapter: string | null, wrap: boolean, past: ReturnType<typeof past>, parts: PlanPart[] }} */ run,
  ) =>
    remoteBurstCmd({
      kind,
      project: plan.project,
      adapter: run.adapter,
      body: ran,
      wrap: run.wrap,
      lanes: plan.lanes,
      past: run.past,
      expect: countedParts(run.parts),
    });
  const start = asCommand(
    command(plan.kind, body ?? ["true"], {
      adapter: plan.adapter,
      wrap: plan.wrap.there,
      past: mainPast,
      parts: counted,
    }),
  );
  const remoteArgs = [
    "--always",
    ...(target ? ["--target", target] : []),
    ...call.commonArgs,
    "--artifacts-out",
    folder,
    "--env",
    shipRunner().env,
    "--env",
    `${TIMES_ENV}=${packTimes(env, dest)}`,
    ...start.env,
    ...envArgs(main),
    ...tasks.flatMap(({ part, label, body: own }) => [
      "--extra-task",
      `${part.name}:${String(part.task?.cpus)}:bash -c ${shellQuote(command(part.name, own, { adapter: null, wrap: !adapterOf(part.adapter).records, past: past(label, [part]), parts: [part] }))}`,
    ]),
    "--",
    ...start.command,
  ];

  const localRun = beside
    ? runBeside({ ...call, here, argv: argvOf(here), past: localPast })
    : null;
  const sentCode = await runBurst(remoteArgs, {
    cwd: root,
    env: call.groupEnv,
    ...(call.digest ? { output: join(folder, STREAM_FILE) } : {}),
  });
  settleStream(folder);
  keepRemote(env, burstKey(plan.label, dest), folder, dest);
  for (const { part, label } of tasks)
    keepRemote(
      env,
      burstKey(label, dest),
      taskFolder(folder, part.name, "run"),
      dest,
    );
  const localCode = localRun ? await localRun : 0;
  if (localRun) joinLocalLog(folder);
  const settled = settleRemote({
    plan,
    rules: call.rules,
    code: sentCode,
    folder,
    root,
    before,
    env,
    write,
    here: here.map((p) => p.name),
    beside,
    address: target,
    localCode,
  });
  if (call.digest)
    handBack({
      head: `remote: ${target ?? "burst"}\n${settled.head}`,
      folder,
      plan,
      code: settled.code,
      started: call.asked,
      bodyAt: call.bodyAt,
      env,
      out: call.out,
      lines: settled.digest,
      route: call.route,
    });
  return settled.code;
}

/**
 * Run the parts the policy keeps here beside the parts a target runs, their log apart until both ended.
 *
 * @param {Context & { folder: string, here: PlanPart[], argv: string[],
 *   past: import("../runner/burst-progress.mjs").Yardstick | null }} call - The call, the parts, the body's
 *   arguments for them and the run they are measured against
 * @returns {Promise<number>} Exit code
 */
function runBeside({
  plan,
  digest,
  root,
  folder,
  here,
  argv,
  past,
  sized,
  sizeArgs,
  pol,
  groupEnv,
}) {
  const localDir = join(folder, HERE_DIR);
  mkdirSync(localDir, { recursive: true });
  return runBurst(
    [
      "--local",
      "--label",
      `${plan.label}:local`,
      ...sizeArgs,
      "--",
      process.execPath,
      join(RUNNER_DIR, "run-burst-progress.mjs"),
      "--log",
      join(folder, LOCAL_LOG),
      "--past",
      JSON.stringify(past),
      "--expect",
      countedParts(here).join(","),
      "--grant",
      JSON.stringify({
        need: sized.need,
        key: sized.key,
        budget: pol.workers.budget,
      }),
      "--",
      process.execPath,
      ...bodyArgs(root, argv),
    ],
    {
      cwd: plan.cwd,
      env: {
        ...groupEnv,
        DOP_CHECK_RUN_DIR: localDir,
        DOP_CHECK_NO_STAMP: "1",
        [LANES_ENV]: JSON.stringify(plan.lanes),
        ...Object.assign({}, ...here.map((p) => p.env ?? {})),
      },
      // Its own log holds the same.
      ...(digest ? { output: devNull } : {}),
    },
  );
}

/**
 * Run a call here. Where a target may run it, `dop burst --remote <id>` can still push it while it
 * waits, and it then comes home as a remote run does.
 *
 * @param {Context & { folder: string | null }} call - The call and its run folder, null for none
 * @returns {Promise<number>} Exit code
 */
async function runHere(call) {
  const { plan, rules, root, env, write, history, folder, localOnly, nested } =
    call;
  const before = snapshot(root);
  const past = yardstick(history, plan.label, null);
  if (!nested)
    writePlannedLanes(
      folder,
      plannedLanes({
        parts: plan.parts,
        here: null,
        there: null,
        apart: [],
        pasts: { main: past },
      }),
    );
  const spec = {
    ...bodySpec({
      plan,
      root,
      folder,
      digest: call.digest,
      sized: call.sized,
      budget: call.pol.workers.budget,
    }),
    // A run inside another run's progress leaves the counting to its parent.
    counts: !nested && !env["DOP_CHECK_PROGRESS_FILE"],
    past,
    // What it counts against when it is pushed to a target while it waits.
    remotePast: yardstick(history, plan.label, PUSHED_TARGET),
  };
  const bodyScript = join(RUNNER_DIR, "run-burst-body.mjs");
  const start = asCommand(pushableBodyScript(process.execPath, bodyScript));
  // `dop-burst` pipes the body's output here, so only this process sees that its caller sent it
  // into the run's log: a body told so appends no copy of its own.
  const ownLog = join(env["DOP_CHECK_RUN_DIR"] || root, "log.txt");
  const teed = !folder && stdioFdsOf(ownLog).includes(1);
  const code = await runBurst(
    [
      ...(localOnly ? ["--local"] : []),
      ...call.commonArgs,
      ...(folder ? ["--artifacts-out", folder] : []),
      "--env",
      `DOP_CHECK_SPEC=${packText(JSON.stringify(spec))}`,
      ...(localOnly
        ? []
        : [
            ...start.env,
            "--env",
            shipRunner().env,
            "--env",
            `${TIMES_ENV}=${packTimes(env, PUSHED_TARGET)}`,
          ]),
      ...envArgs(plan.parts),
      "--",
      ...(localOnly ? [process.execPath, bodyScript] : start.command),
    ],
    {
      cwd: plan.cwd,
      env: teed
        ? { ...call.groupEnv, [OUTPUT_TEED_ENV]: ownLog }
        : call.groupEnv,
      ...(folder ? { output: join(folder, STREAM_FILE) } : {}),
    },
  );
  if (!folder) return code;
  settleStream(folder);

  const run = { plan, rules, code, folder, root, before, env, write };
  // The tree a target tested came home: the run was pushed while it waited.
  const pushed = existsSync(join(folder, TREE_FILE));
  if (pushed)
    keepRemote(env, burstKey(plan.label, PUSHED_TARGET), folder, PUSHED_TARGET);
  const settled = pushed
    ? settleRemote(run)
    : { code, head: "", digest: settleHere(run) };
  if (call.digest)
    handBack({
      head: settled.head,
      folder,
      plan,
      code: settled.code,
      started: call.asked,
      bodyAt: bodyStart(folder, call.bodyAt),
      env,
      out: call.out,
      lines: settled.digest,
      route: call.route,
    });
  return settled.code;
}
