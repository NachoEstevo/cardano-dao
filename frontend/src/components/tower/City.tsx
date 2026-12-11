import type { ReactNode } from "react";

import { iso, slab, wall, type Box } from "./iso";
import { TowerDrawing, Tree } from "./Tower";
import type { TowerSpec } from "./towerModel";

/** Lots and streets of the sample city. It shows every state and no campaign in particular. */
const PITCH = 8.4;
const GROUND: Box = { x: 0, y: 0, width: PITCH * 3.1, depth: PITCH * 3.1, from: -1.6, to: 0 };

interface Lot {
  readonly column: number;
  readonly row: number;
  readonly spec: TowerSpec;
}

const LOTS: readonly Lot[] = [
  { column: -1, row: -1, spec: { seed: "cobalt", shares: [4, 3, 3], funded: 1, paid: 3, floors: 20 } },
  { column: 0, row: -1, spec: { seed: "cedar", shares: [5, 5], funded: 1, paid: 2, floors: 16 } },
  { column: -1, row: 0, spec: { seed: "atlas", shares: [3, 3, 4], funded: 1, paid: 3, floors: 14 } },
  { column: 1, row: -1, spec: { seed: "comet", shares: [4, 3, 3], funded: 1, paid: 1, floors: 12 } },
  { column: 0, row: 0, spec: { seed: "hazel", shares: [3, 3, 4], funded: 1, paid: 2, floors: 12 } },
  { column: -1, row: 1, spec: { seed: "delta", shares: [4, 6], funded: 1, paid: 1, floors: 9 } },
  { column: 1, row: 0, spec: { seed: "meadow", shares: [5, 5], funded: 1, paid: 2, floors: 8 } },
  { column: 0, row: 1, spec: { seed: "ember", shares: [5, 5], funded: 0.4, paid: 0, adding: 0.2, floors: 8 } },
];

interface Car {
  readonly x: number;
  readonly y: number;
  readonly along: "x" | "y";
  readonly hue: number;
}

const CARS: readonly Car[] = [
  { x: PITCH / 2, y: -5, along: "y", hue: 30 },
  { x: -PITCH / 2, y: 6.5, along: "y", hue: 95 },
  { x: 6.5, y: PITCH / 2, along: "x", hue: 250 },
  { x: -8, y: -PITCH / 2, along: "x", hue: 350 },
  { x: PITCH / 2, y: 8.5, along: "y", hue: 160 },
];

function CarDrawing({ along, hue }: Pick<Car, "along" | "hue">) {
  const body: Box = {
    x: 0,
    y: 0,
    width: along === "x" ? 1.3 : 0.62,
    depth: along === "x" ? 0.62 : 1.3,
    from: 0.08,
    to: 0.42,
  };
  const cabin: Box = { ...body, width: body.width * 0.62, depth: body.depth * 0.62, from: 0.42, to: 0.7 };
  return (
    <g style={{ ["--hue" as string]: hue }}>
      {[body, cabin].map((box) => (
        <g key={box.from}>
          <path className="tower__wall-left" d={wall(box, "left", 0, 1, box.from, box.to)} />
          <path className="tower__wall-right" d={wall(box, "right", 0, 1, box.from, box.to)} />
          <path className="tower__wall-top" d={slab(box, box.to)} />
        </g>
      ))}
    </g>
  );
}

function Park() {
  const plate: Box = { x: 0, y: 0, width: 6.6, depth: 6.6, from: -0.5, to: 0 };
  const pond: Box = { ...plate, x: 0.5, y: 0.5, width: 2.6, depth: 2.6 };
  return (
    <g>
      <path className="tower__lot-top" d={slab(plate, 0)} />
      <path className="tower__lawn" d={slab(plate, 0, 0.45)} />
      <path className="city__water" d={slab(pond, 0)} />
      <Tree x={-2} y={-1.4} size={1.2} />
      <Tree x={-0.8} y={-2.2} />
      <Tree x={2.4} y={-1.8} size={1.1} />
      <Tree x={-2.2} y={1.4} />
      <Tree x={-1.4} y={2.5} size={1.15} />
      <Tree x={2.3} y={2.3} size={0.9} />
    </g>
  );
}

interface Piece {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly node: ReactNode;
  readonly rise?: boolean;
}

/** Farther pieces first, so that nearer ones cover them. */
const PIECES: readonly Piece[] = [
  ...LOTS.map(({ column, row, spec }) => ({
    key: spec.seed,
    x: column * PITCH,
    y: row * PITCH,
    node: <TowerDrawing spec={spec} />,
    rise: true,
  })),
  { key: "park", x: PITCH, y: PITCH, node: <Park /> },
  ...CARS.map((car, index) => ({ key: `car-${index}`, x: car.x, y: car.y, node: <CarDrawing {...car} /> })),
].sort((a, b) => a.x + a.y - (b.x + b.y));

function streets(): string {
  const half = GROUND.width / 2;
  return [-PITCH / 2, PITCH / 2]
    .flatMap((at) => [
      [iso(at, -half), iso(at, half)],
      [iso(-half, at), iso(half, at)],
    ])
    .map(([from, to]) => `M${from?.join(" ")}L${to?.join(" ")}`)
    .join("");
}

export function City({ className }: { readonly className?: string }) {
  return (
    <svg
      className={className ? `city ${className}` : "city"}
      viewBox="0 0 680 600"
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(340 404)">
        <path className="city__side-left" d={wall(GROUND, "left", 0, 1, GROUND.from, 0)} />
        <path className="city__side-right" d={wall(GROUND, "right", 0, 1, GROUND.from, 0)} />
        <path className="city__ground" d={slab(GROUND, 0)} />
        <path className="city__street" d={streets()} />
        {PIECES.map(({ key, x, y, node, rise }, index) => {
          const [px, py] = iso(x, y);
          return (
            <g key={key} transform={`translate(${px} ${py})`}>
              <g className={rise ? "city__rise" : undefined} style={{ animationDelay: `${index * 60}ms` }}>
                {node}
              </g>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
