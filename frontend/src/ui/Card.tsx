import type { ReactNode } from "react";

export interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly action?: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

export function Card({ title, subtitle, action, footer, className, children }: CardProps) {
  return (
    <section className={className ? `card ${className}` : "card"}>
      {title || subtitle || action ? (
        <header className="card__header">
          <div className="card__heading">
            {title ? <h3 className="card__title">{title}</h3> : null}
            {subtitle ? <p className="card__subtitle">{subtitle}</p> : null}
          </div>
          {action ?? null}
        </header>
      ) : null}
      <div>{children}</div>
      {footer ? <footer className="card__footer">{footer}</footer> : null}
    </section>
  );
}
