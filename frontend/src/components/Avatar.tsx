import { seedBytes } from "./tower/towerModel";

const SIZE = 5;

/** Picture of an address or key, so that people can recognize it without reading it. */
export function Avatar({ seed, size = 32 }: { readonly seed: string; readonly size?: number }) {
  const bytes = seedBytes(seed);
  const hue = Math.round(((bytes[0] ?? 0) / 256) * 360);
  const cells: string[] = [];
  for (let row = 0; row < SIZE; row++) {
    for (let column = 0; column < 3; column++) {
      const bit = row * 3 + column;
      if ((((bytes[1 + (bit >> 3)] ?? 0) >> (bit & 7)) & 1) === 0) continue;
      cells.push(`M${column + 1} ${row + 1}h1v1h-1z`);
      if (column < 2) cells.push(`M${SIZE - column} ${row + 1}h1v1h-1z`);
    }
  }
  return (
    <svg
      className="avatar"
      width={size}
      height={size}
      viewBox="0 0 7 7"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="7" height="7" fill={`oklch(0.9 0.07 ${hue})`} />
      <path d={cells.join("")} fill={`oklch(0.5 0.16 ${hue})`} />
    </svg>
  );
}
