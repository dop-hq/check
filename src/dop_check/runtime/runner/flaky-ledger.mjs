import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runsDir } from "./runs-dir.mjs";

/**
 * Where the machine's flaky ledger lives.
 *
 * @param {Record<string, string | undefined>} [env] - Environment
 * @returns {string} `DOP_CHECK_FLAKY_LEDGER`, else `flaky-ledger.jsonl` beside the run folders
 */
export function ledgerPath(env = process.env) {
  return (
    env["DOP_CHECK_FLAKY_LEDGER"] ?? join(runsDir(env), "flaky-ledger.jsonl")
  );
}

/**
 * Append isolated greens to the ledger, one JSON line each.
 *
 * @param {{ at: string, lane: string, test: string, sha: string, run: string }[]} entries
 *   The lines to add
 * @param {{ path?: string }} [options] - Ledger file
 */
export function appendFlaky(entries, options = {}) {
  const { path = ledgerPath() } = options;
  if (entries.length === 0) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(
    path,
    entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  );
}
