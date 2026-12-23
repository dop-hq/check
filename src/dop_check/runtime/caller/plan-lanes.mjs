import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterOf } from "../runner/adapters.mjs";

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
 * @returns {string[]} The keys their adapters count under
 */
export function countedParts(parts) {
  return [...new Set(parts.map((p) => adapterOf(p.adapter).counts))];
}

/**
 * The lanes a run shows before it starts, in the order of its parts, each with the total the plan or
 * an earlier run knows. Parts that run together in one place show as one lane.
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
  const mixes = (/** @type {PlanPart} */ part) => adapterOf(part.adapter).mixes;
  const totalIn = (
    /** @type {Yardstick | null | undefined} */ past,
    /** @type {PlanPart} */ part,
  ) => past?.parts[adapterOf(part.adapter).counts]?.total ?? null;

  /** @type {PlannedLane[]} */
  const lanes = [];
  let mixed = false;
  for (const part of parts) {
    if (!mixes(part)) {
      if (!part.certain && !apart.includes(part)) continue;
      lanes.push({
        kind: part.lane,
        where: !remote || kept.includes(part) ? "local" : "remote",
        total:
          part.total ?? totalIn(pasts.apart, part) ?? totalIn(pasts.main, part),
        exact: part.total !== undefined,
      });
      continue;
    }
    if (mixed) continue;
    mixed = true;
    const [first, ...rest] = remote ? kept.filter(mixes) : [];
    if (first)
      lanes.push({
        kind: rest.every((p) => p.lane === first.lane)
          ? first.lane
          : MIXED_LANE,
        where: "local",
        total: totalIn(pasts.here, first),
        exact: false,
      });
    if (!remote || kept.length === 0 || there.some(mixes))
      lanes.push({
        kind: MIXED_LANE,
        where: remote ? "remote" : "local",
        total: totalIn(pasts.main, part),
        exact: false,
      });
  }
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
