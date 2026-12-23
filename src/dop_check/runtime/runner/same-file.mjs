/**
 * Whether two spellings name one file: one source may spell more of its path than the other.
 *
 * @param {string} a - A file path
 * @param {string} b - Another
 * @returns {boolean} True when one ends in the other
 */
export const sameFile = (a, b) =>
  a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
