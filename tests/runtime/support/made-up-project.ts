import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const HERE = import.meta.dirname;
export const REPO = join(HERE, "../../..");
export const RUNTIME = join(REPO, "src/dop_check/runtime");
const FIXTURES = join(HERE, "../fixtures");

/** What a call of `dop check` left. */
export type Ended = {
  exit: number | null;
  out: string;
  err: string;
  /** Its run folder, empty when it made none. */
  folder: string;
};

/** A git checkout in a temporary folder, and `dop check` called in it over a stand-in `dop-burst`. */
export class MadeUpProject {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), "dop-check-")));
  readonly root = join(this.dir, "repo");
  readonly runs = join(this.dir, "runs");
  readonly calls = join(this.dir, "calls.jsonl");
  env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"],
    HOME: this.dir,
    DOP_BURST_BIN: join(FIXTURES, "fake-burst.mjs"),
    DOP_BURST_CACHE_DIR: join(this.dir, "burst"),
    DOP_CHECK_RUNS_DIR: this.runs,
    DOP_CHECK_FLAKY_LEDGER: join(this.dir, "ledger.jsonl"),
    FAKE_CALLS: this.calls,
  };

  constructor(files: Record<string, string>) {
    this.write(files);
    this.git("init", "-q", "-b", "main");
    this.commit("first");
  }

  write(files: Record<string, string>): void {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.root, path)), { recursive: true });
      writeFileSync(join(this.root, path), text);
    }
  }

  /** Make this repo's packages those of the project in `folder`. */
  installVitest(folder = ""): void {
    symlinkSync(
      join(REPO, "node_modules"),
      join(this.root, folder, "node_modules"),
    );
  }

  git(...args: string[]): string {
    return execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: this.root, env: this.env, encoding: "utf8" },
    );
  }

  commit(message: string): void {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }

  /** Call `dop check` in a folder of the checkout. */
  check(
    args: string[],
    {
      env = {},
      folder = "",
    }: { env?: NodeJS.ProcessEnv; folder?: string } = {},
  ): Ended {
    const r = spawnSync(
      process.execPath,
      [join(RUNTIME, "caller/main.mjs"), ...args],
      {
        cwd: join(this.root, folder),
        env: { ...this.env, ...env },
        encoding: "utf8",
      },
    );
    return {
      exit: r.status,
      out: r.stdout,
      err: r.stderr,
      folder: /run folder: (\S+)/.exec(r.stdout)?.[1] ?? "",
    };
  }

  /** The arguments of each run handed to `dop-burst`. */
  handed(): string[][] {
    return readFileSync(this.calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
  }

  /** The run folders there are. */
  folders(): string[] {
    try {
      return readdirSync(this.runs, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** The files of a project with rules of its own, whose body is `body`. */
export const withRules = (body: string): Record<string, string> => ({
  "dop-check.json": JSON.stringify({ rules: ["node", "./rules.mjs"] }),
  "rules.mjs": readFileSync(join(FIXTURES, "made-up-rules.mjs"), "utf8"),
  "body.mjs": body,
  ".gitignore": "node_modules\n",
});

/** What `dop-burst` answers for a run it sends to a target. */
export const TO_TARGET = JSON.stringify({
  place: "remote",
  target: "far",
  profile: "p",
  reason: "made up",
});
