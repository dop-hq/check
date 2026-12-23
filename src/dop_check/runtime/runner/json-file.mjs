import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The object a JSON file holds.
 *
 * @param {string} file - The file
 * @returns {Record<string, unknown> | null} Its object, null for none or an unreadable file
 */
export function readJsonObject(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Write a JSON file whole: a temporary file beside it, renamed over it, so a reader never sees
 * half of it.
 *
 * @param {string} file - The file; its folder is made when missing
 * @param {unknown} value - Its content
 */
export function writeWhole(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}
