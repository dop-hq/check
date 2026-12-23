import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readServed } from "../../src/dop_check/runtime/runner/serve-tests.mjs";
import {
  MadeUpProject,
  RUNTIME,
  TO_TARGET,
  withRules,
} from "./support/made-up-project.ts";

/**
 * A server command that builds nothing: one process per worker, each a server on a port of its own,
 * as a project does that gives every worker its own preview. `mode.json` says how it behaves.
 */
const SERVE = `import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const mode = JSON.parse(readFileSync("mode.json", "utf8"));
const note = (pid) => appendFileSync(process.env.HOME + "/pids", pid + "\\n");
note(process.pid);
const count = Math.min(Number(process.env.DOP_CHECK_SERVE_WORKERS), mode.most ?? 99);
console.log("told " + process.env.DOP_CHECK_SERVE_WORKERS + " workers");
console.log('{"just":"a log line"}');
console.error("building");
if (mode.fail) { console.error("no such module"); process.exit(3); }
const servers = [];
const ports = await Promise.all(Array.from({ length: count }, () => new Promise((up) => {
  const one = spawn(process.execPath, ["server.mjs"], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(one);
  note(one.pid);
  one.stdout.on("data", (text) => up(String(text).trim()));
})));
if (mode.mute) await new Promise(() => setInterval(() => {}, 1000));
console.log(JSON.stringify({ version: mode.version ?? 2, env: { PORTS: ports.join(",") }, workers: count }));
if (mode.slow) process.on("SIGTERM", () => {
  // ends when its servers have, and does not tell them to
  const left = setInterval(() => { if (servers.every((one) => one.exitCode !== null)) { clearInterval(left); process.exit(0); } }, 20);
});
if (mode.dies) setTimeout(() => process.exit(0), 300);
setInterval(() => {}, 1000);
`;
const SERVER = `import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
if (JSON.parse(readFileSync("mode.json", "utf8")).slow) process.on("SIGTERM", () => setTimeout(() => {
  appendFileSync(process.env.HOME + "/ended", process.pid + "\\n");
  process.exit(0);
}, 1000));
const server = createServer((_, answer) => answer.end("hello"));
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;
/** A spec whose tests ask the server of their own worker. */
const spec = (
  more = "",
) => `import { existsSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
const ports = (process.env.PORTS ?? "").split(",");
const hello = async () => {
  const port = ports[test.info().parallelIndex];
  return (await fetch("http://127.0.0.1:" + port)).text();
};
test("is served", async () => expect(await hello()).toBe("hello"));
${more}`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("a line of the server's command", () => {
  it("is its answer when it has a version and an environment", () => {
    expect(readServed('{"version":2,"env":{"A":"1"},"workers":3}')).toEqual({
      version: 2,
      env: { A: "1" },
      workers: 3,
    });
  });

  it.each(["listening", "{ not json", '{"level":"info"}', '{"version":2}'])(
    "is output like any other: %s",
    (line) => {
      expect(readServed(line)).toBeNull();
    },
  );

  it.each([
    ['{"version":9,"env":{}}', /version 9/],
    ['{"version":2,"env":{"PORT":80}}', /«env»/],
    ['{"version":2,"env":null}', /«env»/],
    ['{"version":2,"env":{},"workers":0}', /«workers»/],
  ])("is refused: %s", (line, said) => {
    expect(() => readServed(line)).toThrow(said);
  });
});

describe("the server of a project's e2e tests", { timeout: 60_000 }, () => {
  let project: MadeUpProject;
  beforeEach(() => {
    project = new MadeUpProject({
      "package.json": '{ "type": "module" }\n',
      ".gitignore": "node_modules\n",
      "dop-check.json": JSON.stringify({ serve: ["node", "serve.mjs"] }),
      "mode.json": "{}",
      "serve.mjs": SERVE,
      "server.mjs": SERVER,
      "playwright.config.ts": `export default { testDir: "e2e", fullyParallel: true, projects: [{ name: "one" }] };\n`,
      "e2e/a.spec.ts": spec(),
    });
    project.installVitest();
  });
  afterEach(() => {
    // What a failed test left running
    if (existsSync(join(project.dir, "pids")))
      for (const pid of pids().filter(alive)) process.kill(pid, "SIGKILL");
    project.remove();
  });
  const mode = (value: object) =>
    project.write({ "mode.json": JSON.stringify(value) });
  const record = (folder: string) =>
    JSON.parse(readFileSync(join(folder, "run.json"), "utf8"));
  const pids = () =>
    readFileSync(join(project.dir, "pids"), "utf8")
      .trim()
      .split("\n")
      .map(Number);
  const serveLog = (folder: string) =>
    readFileSync(join(folder, "serve.log"), "utf8");
  /** The body itself, as a target or dop-burst starts it. */
  const startBody = (workers: string) => {
    const body = spawn(
      process.execPath,
      [
        join(RUNTIME, "runner/retry.mjs"),
        "playwright",
        `--around=${JSON.stringify({ serve: ["node", "serve.mjs"] })}`,
        "--launch",
        "node_modules/@playwright/test/cli.js",
        "test",
      ],
      {
        cwd: project.root,
        env: { ...project.env, DOP_CHECK_PLAYWRIGHT_WORKERS: workers },
        stdio: "ignore",
      },
    );
    const ended = new Promise((resolve) =>
      body.on("exit", (code, by) => resolve(by ?? code)),
    );
    return { body, ended };
  };
  const WORKERS = { DOP_CHECK_GRANT_WORKERS: "2" };

  it.each([
    ["here", {}],
    ["on a target", { FAKE_ROUTE: TO_TARGET }],
  ])("is up for the tests and gone after them, %s", (_where, env) => {
    const { exit, out, folder } = project.check(["e2e"], {
      env: { ...WORKERS, ...env },
    });
    expect(exit, out).toBe(0);
    expect(serveLog(folder)).toMatch(/told \d+ workers?[^]*building/);
    expect(record(folder).outcome).toBe("passed");
    expect(pids().length).toBeGreaterThan(1);
    expect(pids().filter(alive)).toEqual([]);
  });

  it("may carry fewer workers than it was told, and the tests take as many", () => {
    mode({ most: 1 });
    project.write({
      "e2e/a.spec.ts": spec(
        `for (const n of [1, 2, 3]) test("again " + n, async () => {
  expect(await hello()).toBe("hello");
  expect(test.info().config.workers).toBe(1);
});\n`,
      ),
    });
    const { exit, out, folder } = project.check(["e2e"], {
      env: { DOP_CHECK_PLAYWRIGHT_WORKERS: "3" },
    });
    expect(exit, out).toBe(0);
    expect(serveLog(folder)).toContain("told 3 workers");
    expect(readFileSync(join(folder, "log.txt"), "utf8")).toMatch(
      /serve: up after [\d.]+ s, for 1 worker\n/,
    );
  });

  it("stays for the isolated retry, and goes after a red one", () => {
    project.write({
      "e2e/a.spec.ts": spec(`test("is red once", async () => {
  expect(await hello()).toBe("hello");
  const seen = process.env.HOME + "/seen";
  const before = existsSync(seen);
  writeFileSync(seen, "");
  expect(before).toBe(true);
});\n`),
    });
    const once = project.check(["e2e"]);
    expect(once.exit, once.out).toBe(0);
    expect(once.out).toMatch(/flaky/i);
    project.write({
      "e2e/a.spec.ts": spec(`test("is red", () => expect(1).toBe(2));\n`),
    });
    const { exit, out } = project.check(["e2e"]);
    expect(exit).toBe(1);
    expect(out).toMatch(/reds: 1 in 1 groups/);
    expect(pids().filter(alive)).toEqual([]);
  });

  it.each([
    ["here", {}],
    ["on a target", { FAKE_ROUTE: TO_TARGET }],
  ])(
    "leaves an error and no verdict when it does not come up, %s",
    (_where, env) => {
      mode({ fail: true });
      const { exit, out, folder } = project.check(["e2e", "--intent", "red"], {
        env,
      });
      expect(exit).toBe(1);
      expect(out).toContain("outcome error");
      expect(out).toMatch(/SERVE ERROR \(no test ran\).*serve\.log/);
      expect(readFileSync(join(folder, "log.txt"), "utf8")).toContain(
        "  | no such module",
      );
      expect(record(folder)).toMatchObject({
        outcome: "error",
        exit_code: 1,
        error: "no test ran: it ended before it said that it is up",
      });
    },
  );

  it("has a time to come up in", () => {
    mode({ mute: true });
    const { exit, out, folder } = project.check(["e2e"], {
      env: { DOP_CHECK_SERVE_TIMEOUT_MS: "1500" },
    });
    expect(exit).toBe(1);
    expect(out).toContain("did not say that it is up within 1.5 s");
    expect(record(folder).outcome).toBe("error");
    expect(pids().length).toBeGreaterThan(1);
    expect(pids().filter(alive)).toEqual([]);
  });

  it("takes the result with it when it ends before the tests, green or as red as expected", () => {
    mode({ dies: true });
    const waits = (red: boolean) =>
      `import { expect, test } from "@playwright/test";
test("waits", async () => { await new Promise((r) => setTimeout(r, 1500)); expect(${String(!red)}).toBe(true); });\n`;
    project.write({ "e2e/a.spec.ts": waits(false) });
    const green = project.check(["e2e"]);
    expect(green.exit).toBe(1);
    expect(green.out).toContain(
      "SERVE ERROR (the server ended before its tests)",
    );
    expect(record(green.folder)).toMatchObject({
      outcome: "error",
      exit_code: 1,
    });
    project.write({ "e2e/a.spec.ts": waits(true) });
    const red = project.check(["e2e", "--intent", "red"]);
    expect(red.exit).toBe(1);
    expect(record(red.folder).outcome).toBe("error");
  });

  it("is told of one worker where the machine names none, and the tests take one", async () => {
    project.write({
      "e2e/a.spec.ts": spec(
        `for (const n of [1, 2, 3]) test("again " + n, async () => expect(await hello()).toBe("hello"));\n`,
      ),
    });
    expect(await startBody("").ended).toBe(0);
    expect(pids()).toHaveLength(2);
  });

  it("is told of the workers a target of the run's own carries, also for a run pushed there while it waited", async () => {
    const artifacts = join(project.dir, "artifacts");
    const body = spawn(
      process.execPath,
      [join(RUNTIME, "runner/run-burst-body.mjs")],
      {
        cwd: project.root,
        env: {
          ...project.env,
          DOP_CHECK_DEDICATED_RUNNER: "1",
          DOP_BURST_ARTIFACTS: artifacts,
          DOP_CHECK_SPEC: JSON.stringify({
            kind: "e2e",
            adapter: "playwright",
            cwd: project.root,
            args: ["node_modules/@playwright/test/cli.js", "test"],
            wrap: true,
            serve: ["node", "serve.mjs"],
          }),
        },
      },
    );
    let out = "";
    for (const stream of [body.stdout, body.stderr])
      stream.setEncoding("utf8").on("data", (text: string) => {
        out += text;
      });
    const exit = await new Promise((resolve) => body.on("close", resolve));
    expect(exit, out).toBe(0);
    const [, count] = /^playwright: (\d+) workers? \(\d+ cpus/m.exec(out) ?? [];
    expect(count, out).toBeDefined();
    expect(serveLog(artifacts)).toContain(`told ${String(count)} workers`);
    expect(record(artifacts).workers).toBe(count);
  });

  it("asks every process of the server to end, and the run waits until they have", async () => {
    mode({ slow: true });
    project.write({
      "e2e/a.spec.ts": spec(
        `test("is served too", async () => expect(await hello()).toBe("hello"));\n`,
      ),
    });
    const how = await startBody("2").ended;
    // Looked at once and at once: a server that is only about to end is one that outlived its run.
    const left = pids().filter(alive);
    expect(how).toBe(0);
    expect(left).toEqual([]);
    const ended = readFileSync(join(project.dir, "ended"), "utf8");
    expect(ended.trim().split("\n").map(Number).sort()).toEqual(
      pids().slice(1).sort(),
    );
  });

  it.each(["SIGTERM", "SIGKILL"] as const)(
    "is gone when its run is ended by %s",
    async (signal) => {
      project.write({
        "e2e/a.spec.ts": `import { test } from "@playwright/test";
import { writeFileSync } from "node:fs";
test("hangs", async () => {
  test.setTimeout(0);
  writeFileSync(process.env.HOME + "/hangs", String(process.pid));
  await new Promise((r) => setTimeout(r, 20000));
});\n`,
      });
      const { body, ended } = startBody("1");
      const hangs = join(project.dir, "hangs");
      await expect
        .poll(() => existsSync(hangs), { timeout: 20_000 })
        .toBe(true);
      expect(pids().filter(alive).length).toBeGreaterThan(1);
      body.kill(signal);
      const how = await ended;
      if (signal === "SIGTERM") expect(how).not.toBe(0);
      await expect
        .poll(() => pids().filter(alive), { timeout: 10_000 })
        .toEqual([]);
      const worker = Number(readFileSync(hangs, "utf8"));
      if (alive(worker)) process.kill(worker, "SIGKILL");
    },
  );
});

describe("a plan of the project's own rules that cannot be kept", () => {
  it.each([
    [
      { serve: "node serve.mjs", adapter: "playwright" },
      /«serve» is a command/,
    ],
    [{ serve: ["node", "serve.mjs"] }, /starts its server itself/],
    [{ intent: { name: "red", expectRed: [] } }, /an intent needs an adapter/],
  ])("starts nothing: %j", (own, said) => {
    const project = new MadeUpProject(withRules("process.exit(0);\n"));
    try {
      const { exit, err } = project.check(["own"], {
        env: { RULES_PLAN: JSON.stringify(own) },
      });
      expect(exit).toBe(78);
      expect(err).toMatch(said);
      expect(project.folders()).toEqual([]);
    } finally {
      project.remove();
    }
  });
});
