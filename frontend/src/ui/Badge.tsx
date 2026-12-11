import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps {
  readonly tone?: BadgeTone;
  readonly children: ReactNode;
  readonly className?: string;
}

export function Badge({ tone = "neutral", children, className }: BadgeProps) {
  const classes = ["badge", `badge--${tone}`, className ?? ""].filter(Boolean).join(" ");
  return <span className={classes}>{children}</span>;
}
