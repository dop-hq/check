import { gunzipSync, gzipSync } from "node:zlib";
import { REMOTE_FAILED_EXIT } from "./remote-result.mjs";

/**
 * Text too long for one argument or environment variable, packed so it fits: Linux takes 128 KiB for
 * each, and a selection of a whole run part names thousands of test files.
 */

/**
 * The longest text that goes as it is. It stays far below the system's limit, since `dop-burst` and
 * its targets quote the text again.
 */
const PLAIN_MAX = 32_000;

/** What a packed text starts with; JSON never does. */
const PACKED = "gzip:";

const gzipped = (/** @type {string} */ text) =>
  gzipSync(text).toString("base64");

/**
 * @param {string} text - What an argument or a variable is to carry, no text that starts with `gzip:`
 * @returns {string} The text, packed when it is longer than {@link PLAIN_MAX}
 */
export function packText(text) {
  return text.length > PLAIN_MAX ? `${PACKED}${gzipped(text)}` : text;
}

/**
 * @param {string} text - What {@link packText} returned
 * @returns {string} The text it was given
 */
export function unpackText(text) {
  return text.startsWith(PACKED)
    ? gunzipSync(Buffer.from(text.slice(PACKED.length), "base64")).toString()
    : text;
}

/**
 * A shell script as the argument of `bash -c`. A packed one unpacks itself with the runner's `base64`
 * and `gunzip`, and ends as a run that never started where they cannot read it.
 *
 * @param {string} script - The script
 * @returns {string} The script, or one that unpacks and runs it when it is longer than {@link PLAIN_MAX}
 */
export function packScript(script) {
  return script.length > PLAIN_MAX
    ? `s=$(echo ${gzipped(script)} | base64 -d | gunzip) || exit ${String(REMOTE_FAILED_EXIT)}; eval "$s"`
    : script;
}
