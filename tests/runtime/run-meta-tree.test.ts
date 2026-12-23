// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  treeDirty,
  treeOfCommit,
} from "../../src/dop_check/runtime/runner/run-meta.mjs";

describe("the tree state a run records", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "run-meta-tree-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });

  it("is clean on a committed tree, dirty with a tracked or an untracked change, and unknown without git", () => {
    expect(treeDirty(dir)).toBeNull();
    git("init", "-q");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
    expect(treeDirty(dir)).toBe(false);
    writeFileSync(join(dir, "a.txt"), "b\n");
    expect(treeDirty(dir)).toBe(true);
    git("checkout", "-q", "a.txt");
    writeFileSync(join(dir, "new.txt"), "n\n");
    expect(treeDirty(dir)).toBe(true);
  });

  it("tells nothing when the commit moved between the tree's reading and the run's end", () => {
    expect(treeOfCommit({ head: "a", dirty: true }, "a")).toBe(true);
    expect(treeOfCommit({ head: "a", dirty: false }, "a")).toBe(false);
    expect(treeOfCommit({ head: "a", dirty: false }, "b")).toBeNull();
    expect(treeOfCommit({ head: null, dirty: null }, null)).toBeNull();
  });
});
