/** Most lines of an assertion's diff the handback prints under its red. */
export const DETAIL_LINES = 12;

/**
 * A diff as the handback prints it.
 *
 * @param {string[]} diff - Its lines
 * @returns {{ detail: string[], detailMore: number }} The first {@link DETAIL_LINES} lines and how many more there are
 */
export function cutDiff(diff) {
  return {
    detail: diff.slice(0, DETAIL_LINES),
    detailMore: Math.max(0, diff.length - DETAIL_LINES),
  };
}
