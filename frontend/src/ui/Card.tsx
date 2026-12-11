import type { ReactNode } from "react";

export interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly headingLevel?: 2 | 3;
  readonly action?: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

export function Card({
  title,
  subtitle,
  headingLevel = 2,
  action,
  footer,
  className,
  children,
}: CardProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";

  return (
    <section className={className ? `card ${className}` : "card"}>
      {title || subtitle || action ? (
        <header className="card__header">
          <div className="card__heading">
            {title ? <Heading className="card__title">{title}</Heading> : null}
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
