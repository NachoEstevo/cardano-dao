import type { ReactNode } from "react";

import { Scene } from "./tower/Scene";
import type { TowerSpec } from "./tower/towerModel";

/** An empty lot. */
const LOT: TowerSpec = { seed: "quill", shares: [4, 3, 3], funded: 0, paid: 0 };

export interface EmptyProps {
  readonly title: string;
  readonly headingLevel?: 1 | 2;
  readonly spec?: TowerSpec;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}

/** A picture, a line and one way out, for pages with nothing else to show. */
export function Empty({ title, headingLevel = 2, spec = LOT, action, children }: EmptyProps) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <div className="empty">
      <Scene spec={spec} />
      <Heading className="empty__title">{title}</Heading>
      {children ? <p className="empty__text">{children}</p> : null}
      {action ?? null}
    </div>
  );
}
