import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  STALLED_EXIT,
  guardChild,
} from "../../src/dop_check/runtime/runner/for-bodies.mjs";
import {
  MadeUpProject,
  RUNTIME,
  TO_TARGET,
  withRules,
} from "./support/made-up-project.ts";

/** A project's own body: it starts Vitest itself and takes the rest from the package. */
const BODY = `import { spawnSync } from "node:child_process";
import { join } from "node:path";
const dir = process.env.DOP_CHECK_RUNNER_DIR;
console.log("files in " + dir);
const { FILES, notePart, noteStamp, retryOutcome } = await import(join(dir, "for-bodies.mjs"));
const outcomeFile = join(process.env.DOP_CHECK_RUN_DIR, "outcome.json");
const vitest = (args, env) => spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...args], { stdio: "inherit", env }).status;
let code = vitest(["--reporter=default", "--reporter=" + FILES.vitestOutcome], { ...process.env, DOP_CHECK_VITEST_OUTCOME: outcomeFile });
const retried = await retryOutcome({ adapter: "vitest", outcomeFile, alone: async (select, env) => vitest(select, env) });
if (retried.passed) code = 0;
notePart(process.env.DOP_CHECK_RUN_DIR, { name: "tests", result: code === 0 ? "green" : "red", retried: retried.green });
noteStamp(process.env.DOP_CHECK_RUN_DIR, { made: "up" });
process.exit(code);
`;
/** Red in the run of the suite, green when it is alone. */
const FLAKY = `import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
it("loses its race once", () => {
  const seen = existsSync(process.env.HOME + "/seen");
  writeFileSync(process.env.HOME + "/seen", "");
  expect(seen).toBe(true);
});
`;

let project: MadeUpProject;
const dirs: string[] = [];
afterEach(() => {
  project?.remove();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

describe("a project's own body", { timeout: 60_000 }, () => {
  const made = (test: string) => {
    project = new MadeUpProject({ ...withRules(BODY), "a.test.ts": test });
    project.installVitest();
    return project;
  };
  const filesIn = (text: string) => /files in (\S+)/.exec(text)?.[1] ?? "";
  const record = (folder: string) =>
    JSON.parse(readFileSync(join(folder, "run.json"), "utf8"));

  it("finds the package's files beside the caller, retries its reds with them and leaves its notes", () => {
    const ended = made(FLAKY).check(["own"]);
    expect(ended.exit).toBe(0);
    const log = readFileSync(join(ended.folder, "log.txt"), "utf8");
    expect(filesIn(log)).toBe(join(RUNTIME, "runner"));
    expect(log).toContain("a.test.ts::loses its race once");
    expect(record(ended.folder)).toMatchObject({
      stamp: { made: "up" },
      parts: [{ name: "tests", result: "green", retried: ["a.test.ts"] }],
    });
  });

  it("finds them on a target where they were unpacked, outside the checkout", () => {
    const ended = made(FLAKY).check(["own", "--log"], {
      env: { FAKE_ROUTE: TO_TARGET },
    });
    expect(ended.exit).toBe(0);
    const dir = filesIn(ended.out);
    expect(dir).not.toBe("");
    expect(dir.startsWith(RUNTIME)).toBe(false);
    expect(dir.startsWith(project.root)).toBe(false);
    const [run = ""] = project.folders();
    expect(record(join(project.runs, run))).toMatchObject({
      stamp: { made: "up" },
      parts: [{ name: "tests", result: "green", retried: ["a.test.ts"] }],
    });
  });

  it("finds them on CI, and gets no retry there", () => {
    const ended = made(FLAKY).check(["own", "--log"], { env: { CI: "true" } });
    expect(ended.exit).toBe(1);
    expect(filesIn(ended.out)).toBe(join(RUNTIME, "runner"));
  });

  it("stays red when the file is red alone too", () => {
    const ended = made(
      `import { expect, it } from "vitest";\nit("is red", () => expect(1).toBe(2));\n`,
    ).check(["own"]);
    expect(ended.exit).toBe(1);
    expect(record(ended.folder).parts).toMatchObject([
      { name: "tests", result: "red", retried: [] },
    ]);
  });
});

describe("the stall guard", () => {
  const guarded = async (script: string) => {
    const dir = mkdtempSync(join(tmpdir(), "dop-check-stall-"));
    dirs.push(dir);
    const logFile = join(dir, "log.txt");
    const child = spawn(process.execPath, ["-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const said: string[] = [];
    const code = await guardChild(child, {
      label: "e2e",
      runDir: dir,
      logFile,
      intervalMs: 100,
      stallMs: 1500,
      killGraceMs: 500,
      write: (text) => said.push(text),
    }).done;
    return {
      code,
      said: said.join(""),
      dir,
      log: existsSync(logFile) ? readFileSync(logFile, "utf8") : "",
    };
  };

  it("ends a command without output and CPU, and names its log and run folder", async () => {
    const { code, said, dir } = await guarded("setInterval(() => {}, 1000)");
    expect(code).toBe(STALLED_EXIT);
    expect(said).toContain(`log ${join(dir, "log.txt")}; run folder ${dir}`);
  });

  it("ends a grandchild that ignores SIGTERM, even when its parent is gone", async () => {
    const { code, log } = await guarded(
      `const c = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
       console.log("pid " + c.pid); setInterval(() => {}, 1000)`,
    );
    expect(code).toBe(STALLED_EXIT);
    const pid = Number(/pid (\d+)/.exec(log)?.[1]);
    expect(pid).toBeGreaterThan(0);
    // An ended child of an ended parent may stay as a zombie until it is collected.
    const state = (() => {
      try {
        return readFileSync(`/proc/${String(pid)}/stat`, "utf8")
          .split(") ")[1]
          ?.charAt(0);
      } catch {
        return "gone";
      }
    })();
    expect(["gone", "Z"]).toContain(state);
  });

  it("lets a command go on that keeps writing, and passes its exit code", async () => {
    const { code, said, log } = await guarded(
      `let n = 0; const t = setInterval(() => { console.log(n); if (++n === 12) { clearInterval(t); process.exit(5); } }, 200)`,
    );
    expect(code).toBe(5);
    expect(said).toBe("");
    expect(log).toContain("11");
  });
});
