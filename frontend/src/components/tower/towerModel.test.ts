import { describe, expect, it } from "vitest";

import { buildTower, floorsForGoal, towerPalette, type TowerSpec } from "./towerModel";

const SPEC: TowerSpec = { seed: "ab".repeat(32), shares: [3, 7], funded: 0, paid: 0, floors: 14 };

function kinds(spec: Partial<TowerSpec>): string[][] {
  return buildTower({ ...SPEC, ...spec }).tiers.map(({ parts }) => parts.map(({ kind }) => kind));
}

describe("campaign buildings", () => {
  it("stacks one tier for each milestone, with no gaps between them", () => {
    const { tiers, floors } = buildTower(SPEC);
    expect(tiers.map(({ number }) => number)).toEqual([1, 2]);
    expect(tiers[0]?.box.from).toBe(0);
    expect(tiers[1]?.box.from).toBe(tiers[0]?.box.to);
    expect(tiers[1]?.box.to).toBe(floors);
    // The larger payment is the taller tier.
    const [first, second] = tiers.map(({ box }) => box.to - box.from);
    expect(second).toBeGreaterThan(first!);
  });

  it("builds from the ground up as the money arrives", () => {
    expect(kinds({})).toEqual([["plan"], ["plan"]]);
    expect(kinds({ funded: 0.2 })).toEqual([["frame", "plan"], ["plan"]]);
    expect(kinds({ funded: 0.2, adding: 0.3 })).toEqual([["frame", "yours"], ["yours", "plan"]]);
    expect(kinds({ funded: 1 })).toEqual([["frame"], ["frame"]]);
  });

  it("finishes the tiers that were paid and closes the others when a refund is due", () => {
    expect(kinds({ funded: 1, paid: 1 })).toEqual([["finished"], ["frame"]]);
    expect(kinds({ funded: 1, paid: 1, due: true })).toEqual([["finished"], ["closed"]]);
    expect(buildTower({ ...SPEC, funded: 1, paid: 2 }).finished).toBe(true);
    expect(buildTower({ ...SPEC, funded: 1, paid: 1, due: true }).underConstruction).toBe(false);
  });

  it("draws a campaign the same way every time, whatever the amounts are", () => {
    expect(towerPalette(SPEC.seed)).toEqual(towerPalette(SPEC.seed));
    expect(buildTower(SPEC)).toEqual(buildTower(SPEC));
    expect(floorsForGoal(1n)).toBe(9);
    expect(floorsForGoal(45_000_000_000_000_000n)).toBe(14);
    expect(kinds({ funded: Number.NaN, shares: [] })).toEqual([["plan"]]);
  });
});
