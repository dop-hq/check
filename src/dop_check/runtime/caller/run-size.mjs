/**
 * The one size rule of a run: small or large, and so the workers its policy names for it
 * (`caller/default-workers.mjs` where it names none). A run is small while it names fewer files than the policy's threshold;
 * it is large when that count is unknown before it takes its workers, and when its plan calls it
 * wide.
 */

/**
 * The workers a run takes.
 *
 * @param {import("../runner/run-format.mjs").PlanSize} size - What its plan says of its size
 * @param {import("./default-workers.mjs").Workers} workers - The workers in force
 * @returns {{ key: string, need: number }} The policy key of its workers and how many it takes,
 *   never more than the budget
 */
export function runSize({ count, wide, below, small, large }, workers) {
  const threshold =
    below === "e2e" ? workers.smallBelowE2e : workers.smallBelow;
  const key = !wide && count !== null && count < threshold ? small : large;
  const need = workers.need[key];
  return { key, need: Math.min(need ?? workers.budget, workers.budget) };
}
