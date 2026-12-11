import type { ReactNode } from "react";

export type NoticeTone = "info" | "success" | "warning" | "danger";

export interface NoticeProps {
  readonly tone: NoticeTone;
  readonly title: string;
  readonly action?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

export function Notice({ tone, title, action, className, children }: NoticeProps) {
  const role = tone === "danger" || tone === "warning" ? "alert" : "status";
  const classes = ["notice", `notice--${tone}`, className ?? ""].filter(Boolean).join(" ");

  return (
    <div className={classes} role={role}>
      <div className="notice__top">
        <p className="notice__title">{title}</p>
        {action ?? null}
      </div>
      <div className="notice__body">{children}</div>
    </div>
  );
}
