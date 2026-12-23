import { describe, expect, it } from "vitest";
import { runSize } from "../../src/dop_check/runtime/caller/run-size.mjs";

/** Made-up workers: values the repo ships nowhere, so the rule is proven and not a value. */
const workers = {
  budget: 7,
  smallBelow: 9,
  smallBelowE2e: 2,
  smallLeast: 2,
  need: {
    "test:small": 1,
    "test:large": 3,
    "related:small": 2,
    "related:large": 5,
    "verify:small": 1,
    "verify:large": 6,
    "full:large": 7,
    "e2e:small": 2,
    "e2e:large": 4,
    checks: 1,
  },
} as const;

/** The workers of a run of `kind` that names `count` files. */
const taken = (
  kind: string,
  count: number | null,
  { wide = false, from = workers as Parameters<typeof runSize>[1] } = {},
) =>
  runSize(
    {
      count,
      wide,
      below: kind === "e2e" ? "e2e" : "default",
      small: `${kind}:small`,
      large: `${kind}:large`,
    },
    from,
  );

describe("a run's size", () => {
  it("is small below the threshold of files and large from it, taking that size's workers", () => {
    expect(taken("test", 8)).toEqual({ key: "test:small", need: 1 });
    expect(taken("test", 9)).toEqual({ key: "test:large", need: 3 });
  });

  it("weighs an e2e run by the policy's own threshold for it", () => {
    expect(taken("e2e", 1)).toEqual({ key: "e2e:small", need: 2 });
    expect(taken("e2e", 2)).toEqual({ key: "e2e:large", need: 4 });
  });

  it("is large when the count is unknown or the plan calls it wide", () => {
    expect(taken("related", null).key).toBe("related:large");
    expect(taken("verify", 1).key).toBe("verify:small");
    expect(taken("verify", 1, { wide: true }).key).toBe("verify:large");
  });

  it("never needs more workers than the budget, and all of it where the policy names none", () => {
    const small = { ...workers, budget: 4 };
    expect(taken("full", null, { from: small }).need).toBe(4);
    expect(taken("unnamed", null).need).toBe(7);
  });
});
