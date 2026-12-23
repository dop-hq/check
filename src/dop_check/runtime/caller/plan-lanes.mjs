import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** @typedef {import("../runner/run-format.mjs").PlanPart} PlanPart */
/** @typedef {import("../runner/burst-progress.mjs").Yardstick} Yardstick */

/**
 * A lane of a run before it starts.
 *
 * @typedef {{ kind: string, where: "local" | "remote", total: number | null, exact: boolean }} PlannedLane
 */

/** The lane of parts that would show in more than one. */
const MIXED_LANE = "tests";

/**
 * The progress parts a run's parts count in, each once, so its share waits until each is known.
 *
 * @param {readonly PlanPart[]} parts - The parts
 * @returns {string[]} `turbo`, `vitest`, `e2e`
 */
export function countedParts(parts) {
  return [...new Set(parts.map((p) => p.counts))];
}

/**
 * The lanes a run shows before it starts: the checks, the tests of each place and the e2e, each with
 * the total the plan or an earlier run knows.
 *
 * @param {{ parts: readonly PlanPart[], here: readonly PlanPart[] | null, there: readonly PlanPart[] | null,
 *   apart: readonly PlanPart[], pasts: { main: Yardstick | null, here?: Yardstick | null,
 *   apart?: Yardstick | null } }} run - The plan's parts; those that run here, null for none kept apart
 *   here; those of a target's first task, null for a run here; those with a task of their own; and
 *   the earlier runs each place is measured against
 * @returns {PlannedLane[]} The lanes
 */
export function plannedLanes({ parts, here, there, apart, pasts }) {
  const remote = there !== null;
  const kept = here ?? [];
  const at = (/** @type {PlanPart} */ part) =>
    !remote || kept.includes(part) ? "local" : "remote";
  const total = (/** @type {string} */ counts) =>
    pasts.main?.parts[counts]?.total ?? null;
  /** @type {PlannedLane[]} */
  const lanes = [];
  for (const part of parts.filter((p) => p.counts === "turbo"))
    lanes.push({
      kind: part.lane,
      where: at(part),
      total: part.total ?? total("turbo"),
      exact: part.total !== undefined,
    });
  const tests = parts.filter((p) => p.counts === "vitest");
  const hereTests = remote ? kept.filter((p) => p.counts === "vitest") : [];
  if (hereTests.length > 0) {
    const lane = hereTests[0]?.lane ?? MIXED_LANE;
    lanes.push({
      kind: hereTests.every((p) => p.lane === lane) ? lane : MIXED_LANE,
      where: "local",
      total: pasts.here?.parts["vitest"]?.total ?? null,
      exact: false,
    });
  }
  if (
    tests.length > 0 &&
    (!remote || kept.length === 0 || there.some((p) => p.counts === "vitest"))
  )
    lanes.push({
      kind: MIXED_LANE,
      where: remote ? "remote" : "local",
      total: total("vitest"),
      exact: false,
    });
  for (const part of parts.filter((p) => p.counts === "e2e"))
    if (part.certain || apart.includes(part))
      lanes.push({
        kind: part.lane,
        where: at(part),
        total: pasts.apart?.parts["e2e"]?.total ?? total("e2e"),
        exact: false,
      });
  return lanes;
}

/**
 * Write the lanes as `plan.json` into the run folder before the run starts, so `pult` shows them
 * while a target still boots.
 *
 * @param {string | null} folder - The run folder, nothing written without one
 * @param {PlannedLane[]} lanes - The lanes
 */
export function writePlannedLanes(folder, lanes) {
  if (!folder || lanes.length === 0) return;
  try {
    writeFileSync(join(folder, "plan.json"), JSON.stringify({ lanes }));
  } catch {
    // plan.json is a display convenience
  }
}
