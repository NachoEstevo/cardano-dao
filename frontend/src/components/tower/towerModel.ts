import type { Campaign } from "cardao-build-off-chain";

import type { Box } from "./iso";

/**
 * A campaign drawn as a building. Every milestone is a tier, the first one at
 * the bottom. Money raised turns the plan into a structure, and a paid
 * milestone finishes its tier and turns the lights on.
 */
export interface TowerSpec {
  /** Campaign ID. It picks the color and the shape, so a campaign always looks the same. */
  readonly seed: string;
  /** Size of each milestone against the others, bottom first. */
  readonly shares: readonly number[];
  /** Part of the goal already raised, 0 to 1. */
  readonly funded: number;
  /** Milestones already paid. */
  readonly paid: number;
  /** The unpaid money is going back to contributors. */
  readonly due?: boolean;
  /** Part of the goal that the viewer is about to add, 0 to 1. */
  readonly adding?: number;
  /** Height of the finished building. Larger goals make taller buildings. */
  readonly floors?: number;
}

export type PartKind = "finished" | "frame" | "yours" | "plan" | "closed";

export interface TowerPart {
  readonly kind: PartKind;
  /** Floors, counted from the ground. They can be fractions. */
  readonly box: Box;
}

export interface TowerTier {
  readonly number: number;
  readonly hue: number;
  readonly box: Box;
  readonly parts: readonly TowerPart[];
}

export interface TowerModel {
  readonly palette: TowerPalette;
  readonly floors: number;
  readonly underConstruction: boolean;
  readonly finished: boolean;
  readonly closed: boolean;
  readonly tiers: readonly TowerTier[];
  readonly bytes: readonly number[];
}

/** Hue of the walls and of the sky behind them. */
export interface TowerPalette {
  readonly hue: number;
  readonly sky: number;
}

const DEFAULT_PALETTE: TowerPalette = { hue: 30, sky: 225 };
const PALETTES: readonly TowerPalette[] = [
  DEFAULT_PALETTE,
  { hue: 355, sky: 190 },
  { hue: 160, sky: 310 },
  { hue: 250, sky: 350 },
  { hue: 310, sky: 205 },
  { hue: 205, sky: 340 },
  { hue: 55, sky: 260 },
  { hue: 280, sky: 180 },
];
const MIN_TIER_FLOORS = 2;

/** Stable bytes for any seed. Campaign IDs are hex, and samples use plain words. */
export function seedBytes(seed: string): readonly number[] {
  let state = 2166136261;
  const bytes: number[] = [];
  for (let index = 0; index < 12; index++) {
    for (const char of `${seed}${index}`) {
      state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
    }
    bytes.push((state >>> 11) & 0xff);
  }
  return bytes;
}

export function towerPalette(seed: string): TowerPalette {
  return PALETTES[(seedBytes(seed)[0] ?? 0) % PALETTES.length] ?? DEFAULT_PALETTE;
}

/** From 9 floors for a goal of 100 ada to 14 for a goal of a million or more. */
export function floorsForGoal(goalLovelace: bigint): number {
  const digits = Math.log10(Math.max(1, Number(goalLovelace) / 1_000_000));
  return Math.min(14, Math.max(9, Math.round(6 + digits * 1.4)));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

export function buildTower(spec: TowerSpec): TowerModel {
  const bytes = seedBytes(spec.seed);
  const byte = (index: number) => bytes[index % bytes.length] ?? 0;
  const shares = spec.shares.length > 0 ? spec.shares : [1];
  const total = shares.reduce((sum, share) => sum + Math.max(0, share), 0) || 1;
  const funded = clamp01(spec.funded);
  const reached = clamp01(funded + (spec.adding ?? 0));
  const palette = towerPalette(spec.seed);

  const spare = Math.max(0, (spec.floors ?? 12) - MIN_TIER_FLOORS * shares.length);
  const step = shares.length > 2 ? 0.6 : 0.9;
  let width = 3.4 + (byte(2) % 3) * 0.3;
  let depth = 3.4 + (byte(3) % 3) * 0.3;
  let x = 0;
  let y = 0;
  let floor = 0;
  let start = 0;

  const tiers = shares.map((rawShare, index): TowerTier => {
    if (index > 0) {
      // Set every tier back from the one below, toward a corner that the seed picks.
      const corner = byte(4 + index);
      width = Math.max(2, width - step);
      depth = Math.max(2, depth - step);
      x += corner % 2 === 0 ? -step / 2 : 0;
      y += corner % 4 < 2 ? -step / 2 : 0;
    }
    const share = Math.max(0, rawShare) / total;
    const from = floor;
    const to = from + MIN_TIER_FLOORS + Math.max(0, Math.round(spare * share));
    const box: Box = { x, y, width, depth, from, to };
    const at = (progress: number) =>
      from + (share > 0 ? clamp01((progress - start) / share) : 0) * (to - from);
    const part = (kind: PartKind, low: number, high: number): TowerPart => ({
      kind,
      box: { ...box, from: low, to: high },
    });

    const fundedTo = at(funded);
    const yoursTo = Math.max(fundedTo, at(reached));
    const parts =
      index < spec.paid
        ? [part("finished", from, to)]
        : spec.due
          ? [part("closed", from, fundedTo), part("plan", fundedTo, to)]
          : [part("frame", from, fundedTo), part("yours", fundedTo, yoursTo), part("plan", yoursTo, to)];

    floor = to;
    start += share;
    return {
      number: index + 1,
      hue: palette.hue + index * 14,
      box,
      parts: parts.filter(({ box: b }) => b.to - b.from > 0.001),
    };
  });

  const finished = spec.paid >= shares.length;
  return {
    palette,
    floors: floor,
    underConstruction: !spec.due && !finished,
    finished,
    closed: Boolean(spec.due),
    tiers,
    bytes,
  };
}

/** The drawing of a live campaign. `addingUnits` previews a contribution. */
export function campaignTower(
  id: string,
  campaign: Campaign,
  options: { readonly due: boolean; readonly addingUnits?: number },
): TowerSpec {
  const { terms, positions, evidence } = campaign;
  const sold = positions.reduce((sum, position) => sum + position.units, 0);
  return {
    seed: id,
    shares: terms.milestones.map((milestone) => Number(milestone.unitPrice)),
    funded: terms.goal > 0 ? sold / terms.goal : 0,
    paid: evidence.length,
    due: options.due,
    adding: terms.goal > 0 ? (options.addingUnits ?? 0) / terms.goal : 0,
    floors: floorsForGoal(
      BigInt(terms.goal) * terms.milestones.reduce((sum, m) => sum + m.unitPrice, 0n),
    ),
  };
}
