import type { CSSProperties, ReactNode } from "react";

import { Tower } from "./Tower";
import { seedBytes, towerPalette, type TowerSpec } from "./towerModel";

const CLOUD = "M9 22h44a9 9 0 0 0 1-18 13 13 0 0 0-24-5A11 11 0 0 0 13 5 9 9 0 0 0 9 22Z";
const STARS = [
  [24, 40, 1.6],
  [62, 88, 1.1],
  [88, 26, 1.3],
  [130, 62, 1],
  [176, 22, 1.4],
  [222, 54, 1],
  [262, 18, 1.2],
  [288, 96, 1.5],
  [352, 132, 1.2],
  [380, 30, 1.1],
  [44, 150, 1.2],
  [370, 190, 1],
] as const;

/** Clouds by day, stars by night. The theme decides which ones show. */
export function Sky({ flip = false }: { readonly flip?: boolean }) {
  return (
    <svg
      className="sky"
      viewBox="0 0 400 300"
      preserveAspectRatio="xMidYMin slice"
      aria-hidden="true"
      focusable="false"
      style={flip ? { transform: "scaleX(-1)" } : undefined}
    >
      <circle className="sky__sun" cx="332" cy="96" r="24" />
      <path className="sky__cloud" transform="translate(28 62)" d={CLOUD} />
      <path className="sky__cloud" transform="translate(302 108) scale(1.25)" d={CLOUD} />
      <path className="sky__cloud" transform="translate(96 22) scale(0.7)" d={CLOUD} />
      {STARS.map(([x, y, r]) => (
        <circle key={`${x}-${y}`} className="sky__star" cx={x} cy={y} r={r} />
      ))}
    </svg>
  );
}

export interface SceneProps {
  readonly spec: TowerSpec;
  /** Text alternative. Leave it out when the same facts are written next to the picture. */
  readonly label?: string;
  readonly className?: string;
  /** Keeps the right of the sky clear, for words over it. */
  readonly sunOnLeft?: boolean;
  readonly children?: ReactNode;
}

/** Picture of a campaign: its building under its own sky. */
export function Scene({ spec, label, className, sunOnLeft, children }: SceneProps) {
  return (
    <div
      className={className ? `scene ${className}` : "scene"}
      style={{ "--sky": towerPalette(spec.seed).sky } as CSSProperties}
    >
      <Sky flip={sunOnLeft ?? (seedBytes(spec.seed)[10] ?? 0) % 2 === 0} />
      <Tower spec={spec} label={label} className="scene__tower" />
      {children}
    </div>
  );
}
