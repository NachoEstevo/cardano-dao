/** Isometric projection shared by every drawing. One unit is one tile, and z counts floors. */
export const TILE_X = 12;
export const TILE_Y = 6;
export const FLOOR = 10;

export type Point = readonly [x: number, y: number];
export type Side = "left" | "right";

/** A box standing on the ground, centered at x, y. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly depth: number;
  readonly from: number;
  readonly to: number;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function iso(x: number, y: number, z = 0): Point {
  return [round((x - y) * TILE_X), round((x + y) * TILE_Y - z * FLOOR)];
}

export function polygon(points: readonly Point[]): string {
  return `M${points.map(([x, y]) => `${x} ${y}`).join("L")}Z`;
}

/** Part of a visible wall: `u` runs along the wall from 0 to 1, and z in floors. */
export function wall(box: Box, side: Side, u0: number, u1: number, z0: number, z1: number): string {
  const left = box.x - box.width / 2;
  const front = box.y + box.depth / 2;
  const at = (u: number, z: number) =>
    side === "left"
      ? iso(left + u * box.width, front, z)
      : iso(left + box.width, front - u * box.depth, z);
  return polygon([at(u0, z0), at(u1, z0), at(u1, z1), at(u0, z1)]);
}

/** Horizontal face at height z, inset from the edges of the box. */
export function slab(box: Box, z: number, inset = 0): string {
  const w = box.width / 2 - inset;
  const d = box.depth / 2 - inset;
  return polygon([
    iso(box.x - w, box.y + d, z),
    iso(box.x + w, box.y + d, z),
    iso(box.x + w, box.y - d, z),
    iso(box.x - w, box.y - d, z),
  ]);
}
