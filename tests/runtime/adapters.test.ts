import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { READERS } from "../../src/dop_check/runtime/caller/digest-readers.mjs";
import { parseReds } from "../../src/dop_check/runtime/caller/run-digest.mjs";
import {
  ADAPTERS,
  adapterOf,
  frameworkOf,
  sizedBy,
  type Framework,
  type Outcome,
} from "../../src/dop_check/runtime/runner/adapters.mjs";
import { runRetried } from "../../src/dop_check/runtime/runner/retry.mjs";
import { collectEnv } from "../../src/dop_check/runtime/runner/run-env.mjs";
import {
  measure,
  Tracker,
} from "../../src/dop_check/runtime/runner/run-progress.mjs";
import { countsOf } from "../../src/dop_check/runtime/runner/run-result.mjs";
import { RUNTIME } from "./support/made-up-project.ts";

/** A framework no file of the package knows: its unit is one test, its outcome a list of lines. */
const OUTCOME = "ACME_OUTCOME";
const framework: Framework = {
  command: (argv) => argv,
  alone: ([script = ""], select) => [script, "--only", ...select],
  owned: (env) => Boolean(env[OUTCOME]),
  leaves: ({ dir }) => {
    const file = join(dir, "acme.txt");
    return { file, env: { [OUTCOME]: file } };
  },
  leavesAlone: (env, { dir }) => {
    const file = join(dir, "acme.txt");
    return { file, env: { ...env, [OUTCOME]: file } };
  },
  outcome(file): Outcome {
    const lines = readFileSync(file, "utf8").trim().split("\n");
    return {
      ended: true,
      problems: [],
      tests: lines.map((line) => {
        const [status = "", id = ""] = line.split(" ");
        return {
          id,
          file: id.split("::")[0] ?? "",
          lane: "acme",
          status: status as "passed" | "failed" | "skipped",
          unit: id,
          select: [id],
        };
      }),
    };
  },
};

describe("a framework the package does not know", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "adapters-"));
    ADAPTERS["acme"] = {
      counts: "acme-tests",
      unit: "tests",
      lane: "acme",
      mixes: false,
      workers: { env: "ACME_LAPS", perWorkerBytes: 1, handed: true },
      records: false,
      counter({ clock, mark }) {
        let done = 0;
        const reds: { file: string; name: string; at: number }[] = [];
        return {
          line(line) {
            const [, sign, file = "", name = ""] =
              /^acme (ok|no) (\S+)::(\S+)$/.exec(line) ?? [];
            if (!sign) return false;
            done += 1;
            if (sign === "no") reds.push({ file, name, at: clock() });
            mark(String(done));
            return true;
          },
          part: () =>
            done > 0
              ? {
                  done,
                  total: 2,
                  exact: true,
                  finished: done === 2,
                  red: reds.length,
                }
              : null,
          reds: () => reds,
        };
      },
      tests: (report) =>
        report["acme"]
          ? { passed: report["acme"].ok, total: report["acme"].all }
          : null,
      record: {
        package: "acme",
        valueFlags: ["--lap"],
        selectionFlags: ["--pick"],
        envVars: ["ACME_HOME"],
        read: async (_cwd, overrides) => ({ overrides }),
      },
      framework,
    };
    READERS["acme"] = {
      red(line) {
        const match = /^acme no (\S+)::(\S+)$/.exec(line);
        return match
          ? { file: match[1] ?? "", name: [match[2] ?? ""], at: "x.acme:7" }
          : null;
      },
    };
  });
  afterEach(() => {
    delete ADAPTERS["acme"];
    delete READERS["acme"];
    rmSync(dir, { recursive: true, force: true });
  });

  it("is found by its name and says whether it takes the run's workers", () => {
    expect(frameworkOf("acme")).toBe(framework);
    const names = (...run: Parameters<typeof sizedBy>) =>
      sizedBy(...run).map(({ name }) => name);
    expect(names("acme")).toEqual(["acme"]);
    expect(names(null, ["acme-tests"])).toEqual(["acme"]);
    expect(names(null, ["other"])).toEqual([]);
    expect(() => adapterOf("nobody")).toThrow("acme");
  });

  it("has its reds run alone, each by its own selection, and is green when each passed", async () => {
    const ledger = join(dir, "ledger.jsonl");
    const run = (alone: "passed" | "skipped") => {
      const selected: string[][] = [];
      return runRetried({
        framework,
        env: { DOP_CHECK_FLAKY_LEDGER: ledger },
        write: () => {},
        start: async (extra) => {
          writeFileSync(
            extra[OUTCOME] ?? "",
            "failed x.acme::one\npassed x.acme::two\nfailed x.acme::three\n",
          );
          return 3;
        },
        retry: async (unit, env) => {
          selected.push(framework.alone(["acme"], unit.select, NO_OPTIONS));
          writeFileSync(env[OUTCOME] ?? "", `${alone} ${unit.name}\n`);
          return 0;
        },
      }).then((code) => ({ code, selected }));
    };
    expect(await run("passed")).toEqual({
      code: 0,
      selected: [
        ["acme", "--only", "x.acme::one"],
        ["acme", "--only", "x.acme::three"],
      ],
    });
    expect(
      readFileSync(ledger, "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const { lane, test } = JSON.parse(line);
          return [lane, test];
        }),
    ).toEqual([
      ["acme", "x.acme::one"],
      ["acme", "x.acme::three"],
    ]);
    // A test that did not run alone proves nothing, whatever the exit code says.
    expect((await run("skipped")).code).toBe(3);
  });

  it("shows in the progress with its count and its reds", () => {
    const tracker = new Tracker(null, () => 5);
    tracker.feed("acme ok x.acme::one\nacme no x.acme::two\n");
    const snapshot = tracker.snapshot();
    expect(snapshot.parts["acme-tests"]).toMatchObject({ done: 2, red: 1 });
    expect(measure(snapshot, undefined, 5, {}).shown).toEqual([
      "acme-tests 2/2, 1 rot",
    ]);
    expect(tracker.reds()).toEqual([
      { lane: "acme", file: "x.acme", name: "two", at: 5 },
    ]);
  });

  it("is described by a run's record, and by no other's", async () => {
    const args = ["--lap", "4", "--pick", "x"];
    const own = await collectEnv({ runner: "acme", cwd: dir, args });
    expect(own["acme"]).toEqual({ overrides: ["--lap 4"] });
    expect(own["vitest"]).toBeNull();
    expect(own["env_vars"]).toHaveProperty("ACME_HOME");
    const other = await collectEnv({ runner: "vitest", cwd: dir, args });
    expect(other["acme"]).toBeNull();
  });

  it("has its report counted and its reds handed back", () => {
    writeFileSync(
      join(dir, "results.json"),
      JSON.stringify({ acme: { ok: 1, all: 2 } }),
    );
    expect(countsOf(dir)).toEqual({ passed: 1, total: 2 });
    const reds = parseReds("acme no x.acme::two\nboom\n");
    expect(reds).toMatchObject([
      { where: "x.acme › two", first: "boom", at: "x.acme:7" },
    ]);
  });
});

const NO_OPTIONS = { configured: true };

/** The files that may name a framework: what belongs to one, the two registries and the default rules. */
const MAY_NAME =
  /^(?:vitest|playwright|turbo)-|^(?:adapters|digest-readers|default-rules)\.mjs$/;

describe("the core", () => {
  it("compares no framework's name: only its adapter, its reader and the default rules hold one", () => {
    const naming = ["runner", "caller"].flatMap((folder) =>
      readdirSync(join(RUNTIME, folder))
        .filter((file) => file.endsWith(".mjs") && !MAY_NAME.test(file))
        .map((file) => join(RUNTIME, folder, file))
        .filter((file) =>
          /["'`](?:vitest|playwright|turbo)["'`]|parts\??\.(?:vitest|turbo|e2e)\b/.test(
            readFileSync(file, "utf8")
              .replaceAll(/\/\*[\s\S]*?\*\//g, "")
              .replaceAll(/^\s*\/\/.*$/gm, ""),
          ),
        )
        .map((file) => basename(file)),
    );
    expect(naming).toEqual([]);
  });
});
