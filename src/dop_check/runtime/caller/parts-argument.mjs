/** The flag that names the parts a body runs: `--parts checks,tests`. */
export const PARTS_FLAG = "--parts";

/**
 * A body's arguments with the parts it runs: `--parts` before a selection's `--`, in place
 * of one the arguments named.
 *
 * @param {string[]} args - The body's arguments (`<script> <kind> …`)
 * @param {readonly string[]} parts - The parts
 * @returns {string[]} The arguments
 */
export function withParts(args, parts) {
  const sep = args.indexOf("--");
  const head = sep < 0 ? args : args.slice(0, sep);
  const tail = sep < 0 ? [] : args.slice(sep);
  const at = head.indexOf(PARTS_FLAG);
  const own = at < 0 ? head : head.filter((_, i) => i !== at && i !== at + 1);
  return [...own, PARTS_FLAG, parts.join(","), ...tail];
}
