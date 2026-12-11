import type { CSSProperties } from "react";

import { FLOOR, iso, polygon, slab, wall, type Box, type Side } from "./iso";
import { buildTower, type TowerModel, type TowerPart, type TowerSpec, type TowerTier } from "./towerModel";

const SIDES: readonly Side[] = ["left", "right"];

/** Share of each window cell left as wall: between windows, and between floors. */
const WINDOW_STYLES = [
  { gap: 0.2, sill: 0.26, head: 0.22 },
  { gap: 0.05, sill: 0.34, head: 0.22 },
  { gap: 0.27, sill: 0.06, head: 0.06 },
] as const;

function hueStyle(hue: number): CSSProperties {
  return { "--hue": hue } as CSSProperties;
}

function columnsOf(box: Box, side: Side): number {
  return Math.max(2, Math.round((side === "left" ? box.width : box.depth) * 1.15));
}

function Walls({ box, className }: { readonly box: Box; readonly className: string }) {
  return (
    <>
      <path className={`${className}-left`} d={wall(box, "left", 0, 1, box.from, box.to)} />
      <path className={`${className}-right`} d={wall(box, "right", 0, 1, box.from, box.to)} />
      <path className={`${className}-top`} d={slab(box, box.to)} />
    </>
  );
}

function windows(
  box: Box,
  side: Side,
  bytes: readonly number[],
  keep: (column: number, floor: number) => boolean = () => true,
): string {
  const style = WINDOW_STYLES[(bytes[9] ?? 0) % WINDOW_STYLES.length] ?? WINDOW_STYLES[0];
  const columns = columnsOf(box, side);
  let path = "";
  for (let floor = box.from; floor + 1 <= box.to + 0.01; floor++) {
    for (let column = 0; column < columns; column++) {
      if (!keep(column, floor)) continue;
      path += wall(
        box,
        side,
        (column + style.gap) / columns,
        (column + 1 - style.gap) / columns,
        floor + style.sill,
        floor + 1 - style.head,
      );
    }
  }
  return path;
}

/** Floor slabs and columns of a building that still has no walls. */
function skeleton(box: Box, side: Side): string {
  const columns = columnsOf(box, side);
  let path = "";
  for (let column = 0; column <= columns; column++) {
    const at = column / columns;
    path += wall(box, side, Math.max(0, at - 0.035), Math.min(1, at + 0.035), box.from, box.to);
  }
  for (let floor = box.from; floor < box.to; floor++) {
    path += wall(box, side, 0, 1, floor, Math.min(box.to, floor + 0.22));
  }
  return path + wall(box, side, 0, 1, Math.max(box.from, box.to - 0.22), box.to);
}

function Entrance({ box }: { readonly box: Box }) {
  return (
    <>
      <path className="tower__door" d={wall(box, "left", 0.38, 0.62, 0, 0.95)} />
      <path className="tower__awning" d={wall(box, "left", 0.32, 0.68, 0.95, 1.25)} />
    </>
  );
}

function Part({ part, tier, model }: { readonly part: TowerPart; readonly tier: TowerTier; readonly model: TowerModel }) {
  const { box, kind } = part;
  const isLast = tier.number === model.tiers.length;

  if (kind === "finished") {
    const lit = (salt: number) => (column: number, floor: number) =>
      ((model.bytes[(Math.round(floor) * 5 + column * 3 + salt) % model.bytes.length] ?? 0) + column) % 3 !== 0;
    return (
      <g className="tower__part tower__part--finished">
        <Walls box={box} className="tower__wall" />
        <path className={isLast ? "tower__garden" : "tower__terrace"} d={slab(box, box.to, 0.28)} />
        {SIDES.map((side) => (
          <path key={side} className={`tower__glass-${side}`} d={windows(box, side, model.bytes)} />
        ))}
        {SIDES.map((side, index) => (
          <path key={side} className="tower__glow" d={windows(box, side, model.bytes, lit(index * 4))} />
        ))}
        {tier.number === 1 ? <Entrance box={box} /> : null}
      </g>
    );
  }

  if (kind === "plan") {
    const floors: string[] = [];
    for (let floor = Math.ceil(box.from + 0.4); floor < box.to; floor++) {
      const [a, b, c] = [
        iso(box.x - box.width / 2, box.y + box.depth / 2, floor),
        iso(box.x + box.width / 2, box.y + box.depth / 2, floor),
        iso(box.x + box.width / 2, box.y - box.depth / 2, floor),
      ];
      floors.push(`M${a.join(" ")}L${b.join(" ")}L${c.join(" ")}`);
    }
    return (
      <g className="tower__part tower__part--plan">
        <Walls box={box} className="tower__plan" />
        <path className="tower__plan-floors" d={floors.join("")} />
      </g>
    );
  }

  if (kind === "closed") {
    return (
      <g className="tower__part tower__part--closed">
        <Walls box={box} className="tower__shut" />
        {SIDES.map((side) => (
          <path key={side} className="tower__boarded" d={windows(box, side, model.bytes)} />
        ))}
      </g>
    );
  }

  return (
    <g className={`tower__part tower__part--${kind}`}>
      <Walls box={box} className="tower__void" />
      {SIDES.map((side) => (
        <path key={side} className={`tower__beam-${side}`} d={skeleton(box, side)} />
      ))}
      <path className="tower__deck" d={slab(box, box.to)} />
    </g>
  );
}

export function Tree({ x, y, size = 1 }: { readonly x: number; readonly y: number; readonly size?: number }) {
  const [px, py] = iso(x, y);
  return (
    <g transform={`translate(${px} ${py}) scale(${size})`}>
      <ellipse className="tower__shade" rx="6" ry="2.6" />
      <path className="tower__trunk" d="M0 0V-7" />
      <circle className="tower__leaf" cy="-12" r="7" />
      <circle className="tower__leaf-light" cx="-2.2" cy="-14" r="3.6" />
    </g>
  );
}

function Crane({ model }: { readonly model: TowerModel }) {
  const [x, y] = iso(-2.5, -2.5);
  // It stands behind the building, so it clears the roof of the tallest one at this height.
  const height = Math.min((model.floors + 3) * FLOOR, 140);
  let brace = "";
  for (let rise = 0; rise + 8 <= height; rise += 8) {
    const flip = (rise / 8) % 2 === 0 ? 1 : -1;
    brace += `M${-3 * flip} ${-rise}L${3 * flip} ${-rise - 8}`;
  }
  return (
    <g className="tower__crane" transform={`translate(${x} ${y})`}>
      <path d={`M-3 0V${-height}M3 0V${-height}${brace}`} />
      <path d={`M-26 ${-height}H62M-26 ${-height}L0 ${-height - 13}L62 ${-height}M0 ${-height}v-13`} />
      <path className="tower__crane-weight" d={`M-27 ${-height}h10v8h-10z`} />
      <g className="tower__hook">
        <path d={`M42 ${-height}v14`} />
        <path className="tower__crane-weight" d={`M37 ${-height + 14}h10v6h-10z`} />
      </g>
    </g>
  );
}

function Flag({ model }: { readonly model: TowerModel }) {
  const top = model.tiers[model.tiers.length - 1];
  if (!top) return null;
  const [x, y] = iso(top.box.x, top.box.y, top.box.to);
  return (
    <g className="tower__flag" transform={`translate(${x} ${y})`}>
      <path d="M0 0v-24" />
      <path className="tower__flag-cloth" d="M0-24c6-3 10 3 17 0v10c-7 3-11-3-17 0z" />
    </g>
  );
}

/** Striped tape around the ground floor of a campaign that is paying money back. */
function Tape({ model }: { readonly model: TowerModel }) {
  const base = model.tiers[0]?.box;
  if (!base) return null;
  const box = { ...base, width: base.width + 0.1, depth: base.depth + 0.1 };
  const stripes = (side: Side) =>
    Array.from({ length: 6 }, (_, i) => wall(box, side, i / 6, (i + 0.5) / 6, 0.75, 1.35)).join("");
  return (
    <g className="tower__tape">
      {SIDES.map((side) => (
        <path key={side} d={wall(box, side, 0, 1, 0.75, 1.35)} />
      ))}
      {SIDES.map((side) => (
        <path key={side} className="tower__tape-stripe" d={stripes(side)} />
      ))}
    </g>
  );
}

/** Corners of the lot that can hold a tree: the first two stand behind the building. */
const TREE_SPOTS = [
  [-2.7, 1.2],
  [1.2, -2.7],
  [-2.2, 2.7],
  [2.7, -1.6],
  [2.7, 2.2],
] as const;

/** The building alone, with the center of its lot at 0,0. Use it inside a larger drawing. */
export function TowerDrawing({ spec, lot = 6.6 }: { readonly spec: TowerSpec; readonly lot?: number }) {
  const model = buildTower(spec);
  const plate: Box = { x: 0, y: 0, width: lot, depth: lot, from: -0.5, to: 0 };
  const hasTree = (index: number) => ((model.bytes[index + 3] ?? 0) % 4) > 0;
  const standing = model.tiers[0]?.parts[0]?.kind !== "plan";

  return (
    <g className="tower" style={hueStyle(model.palette.hue)}>
      <Walls box={plate} className="tower__lot" />
      <path className="tower__lawn" d={slab(plate, 0, 0.45)} />
      {TREE_SPOTS.slice(0, 2).map(([x, y], i) => hasTree(i) && <Tree key={i} x={x} y={y} />)}
      {model.underConstruction ? <Crane model={model} /> : null}
      {standing ? (
        <path className="tower__shade" d={polygon([iso(-1.9, 1.9), iso(1.9, 1.9), iso(3.1, 0.5), iso(1.9, -1.9)])} />
      ) : null}
      {model.tiers.map((tier) => (
        <g key={tier.number} style={hueStyle(tier.hue)}>
          {tier.parts.map((part) => (
            <Part key={part.kind} part={part} tier={tier} model={model} />
          ))}
        </g>
      ))}
      {model.closed ? <Tape model={model} /> : null}
      {model.finished ? <Flag model={model} /> : null}
      {TREE_SPOTS.slice(2).map(([x, y], i) => hasTree(i + 2) && <Tree key={i} x={x} y={y} size={0.9} />)}
    </g>
  );
}

const VIEW = { width: 200, height: 226, x: 100, y: 180 } as const;

export interface TowerProps {
  readonly spec: TowerSpec;
  /** Text alternative. Leave it out when the same facts are written next to the drawing. */
  readonly label?: string;
  readonly className?: string;
}

export function Tower({ spec, label, className }: TowerProps) {
  return (
    <svg
      className={className ? `tower-svg ${className}` : "tower-svg"}
      viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <g transform={`translate(${VIEW.x} ${VIEW.y})`}>
        <TowerDrawing spec={spec} />
      </g>
    </svg>
  );
}

function heightPercent(floor: number): number {
  return ((VIEW.y - floor * FLOOR) / VIEW.height) * 100;
}

/** Height of the middle of each tier as a percentage of the drawing, to place labels beside it. */
export function tierPositions(spec: TowerSpec): readonly number[] {
  return buildTower(spec).tiers.map(({ box }) => heightPercent((box.from + box.to) / 2));
}

/** Where the building starts and ends, as percentages of the drawing from its top. */
export function towerSpan(spec: TowerSpec): { readonly top: number; readonly bottom: number } {
  return { top: heightPercent(buildTower(spec).floors), bottom: heightPercent(0) };
}
