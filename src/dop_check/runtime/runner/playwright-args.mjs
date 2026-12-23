/** A `playwright test` command line, as `dop check` reads and extends it. */

/** Flags whose next argument is their value. */
const VALUE_FLAGS = new Set([
  "--add-reporter",
  "--browser",
  "-c",
  "--config",
  "-g",
  "--grep",
  "-G",
  "--grep-invert",
  "--global-timeout",
  "-j",
  "--last-failed-file",
  "--max-failures",
  "--output",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--shard",
  "--test-list",
  "--test-list-invert",
  "--timeout",
  "--trace",
  "--tsconfig",
  "-u",
  "--update-source-method",
  "--ui-host",
  "--ui-port",
  "--workers",
]);

/** Flags that take every argument up to the next flag. */
const LIST_FLAGS = new Set(["--project"]);

/**
 * A flag with the values it takes, or a word that names tests.
 *
 * @typedef {{ flag: string | null, words: string[] }} Piece
 */

/**
 * Take a command line apart.
 *
 * @param {string[]} args - The arguments after `test`
 * @returns {Piece[]} Its pieces in order: `flag` without its value, null for a word that names tests,
 *   and the `words` as they stand
 */
export function piecesOf(args) {
  /** @type {Piece[]} */
  const pieces = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) {
      pieces.push({ flag: null, words: [arg] });
      continue;
    }
    const short = /^-[a-zA-Z]./.test(arg);
    const flag = short ? arg.slice(0, 2) : (arg.split("=")[0] ?? "");
    const words = [arg];
    if (!short && !arg.includes("=")) {
      const takes = LIST_FLAGS.has(flag)
        ? Infinity
        : VALUE_FLAGS.has(flag)
          ? 1
          : 0;
      while (words.length <= takes && i + 1 < args.length) {
        const next = args[i + 1] ?? "";
        if (takes === Infinity && next.startsWith("-")) break;
        words.push(next);
        i += 1;
      }
    }
    pieces.push({ flag, words });
  }
  return pieces;
}

/**
 * The value a flag carries last, which is the one that counts.
 *
 * @param {Piece[]} pieces - A command line
 * @param {string[]} names - The flag's spellings
 * @returns {string | null} The value, null without the flag
 */
function valueOf(pieces, names) {
  const words = pieces.findLast(
    ({ flag }) => flag !== null && names.includes(flag),
  )?.words;
  if (!words) return null;
  return words[1] ?? words[0]?.replace(/^--?[\w-]+=?/, "") ?? null;
}

/** Flags of a run that a test running alone must not repeat: they select, count, size or report. */
const NOT_ALONE = new Set([
  "--add-reporter",
  "--fail-on-flaky-tests",
  "-g",
  "--grep",
  "-G",
  "--grep-invert",
  "-j",
  "--last-failed",
  "--last-failed-file",
  "--max-failures",
  "--only-changed",
  "--output",
  "--pass-with-no-tests",
  "--project",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--shard",
  "--test-list",
  "--test-list-invert",
  "--workers",
  "-x",
]);

/**
 * The flags with which a test of a run runs alone as it did in the run.
 *
 * @param {string[]} args - The run's arguments after `test`
 * @returns {string[]} The flags with their values
 */
export function aloneFlags(args) {
  return piecesOf(args).flatMap(({ flag, words }) =>
    flag === null || NOT_ALONE.has(flag) ? [] : words,
  );
}

/** The reporters that print each red with its error, which the digest reads. */
const PRINTS = ["list", "line", "dot"];

/**
 * The reporters of a run: those the call names, and beside them the JSON report and one that prints.
 *
 * @param {string[]} args - The arguments after `test`
 * @param {boolean} report - The run needs its JSON report
 * @returns {string[]} The flag that names them, to stand after the call's own, empty where that says it all
 */
export function reporterFlag(args, report) {
  const named = valueOf(piecesOf(args), ["--reporter"]);
  const own = named?.split(",") ?? [];
  const added = [
    ...(own.some((r) => PRINTS.includes(r)) ? [] : ["list"]),
    ...(report && !own.includes("json") ? ["json"] : []),
  ];
  return added.length > 0 ? [`--reporter=${[...own, ...added].join(",")}`] : [];
}

/**
 * A text as the part of a regular expression that matches it, since Playwright reads each word that
 * names tests as one.
 *
 * @param {string} text - The text
 * @returns {string} The pattern
 */
export function literally(text) {
  return text.replaceAll(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/**
 * Whether a call names a flag.
 *
 * @param {string[]} args - The arguments after `test`
 * @param {string[]} spellings - The flag's spellings
 * @returns {boolean} True when it does
 */
export function namesFlag(args, spellings) {
  return piecesOf(args).some(
    ({ flag }) => flag !== null && spellings.includes(flag),
  );
}
