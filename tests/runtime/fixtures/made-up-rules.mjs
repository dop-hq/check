// The rules of a made-up project: every kind runs `body.mjs`, and RULES_PLAN overrides the plan.
import { appendFileSync, readFileSync } from "node:fs";

const [verb, kind = "", ...args] = process.argv.slice(2);
const say = (value) =>
  process.stdout.write(JSON.stringify({ version: 2, ...value }));
if (verb === "settle") {
  const result = JSON.parse(readFileSync(0, "utf8"));
  if (process.env.RULES_RESULTS)
    appendFileSync(process.env.RULES_RESULTS, `${JSON.stringify(result)}\n`);
  if (process.env.RULES_SETTLE === "fail") process.exit(1);
  say({
    stamp: null,
    log: [],
    digest: [`settled: ${String(result.code)} ${result.at}`],
  });
} else if (kind === "nothing") {
  say({ answer: { exit: 0, out: "nothing to run\n", err: "" } });
} else {
  say({
    kind,
    label: kind,
    call: ["dop check", kind, ...args].join(" "),
    task: null,
    cwd: process.cwd(),
    project: "",
    argv: ["body.mjs", ...args],
    sentArgv: ["body.mjs", ...args],
    adapter: null,
    configured: true,
    wrap: { here: true, there: true },
    files: null,
    routeCount: null,
    size: {
      count: null,
      wide: false,
      below: "default",
      small: `${kind}:small`,
      large: `${kind}:large`,
    },
    shortCall: false,
    budgetMs: 60_000,
    commit: null,
    fresh: false,
    takesParts: false,
    partsMayStay: false,
    parts: [{ name: "tests", adapter: "vitest", lane: "tests", certain: true }],
    lanes: {},
    notices: [],
    ...JSON.parse(process.env.RULES_PLAN ?? "{}"),
  });
}
