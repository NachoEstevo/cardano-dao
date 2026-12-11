export interface ProgressSegment {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly tone: "dev" | "proto" | "ana" | "bruno";
}

export interface ProgressProps {
  readonly label: string;
  readonly valueText?: string;
  readonly value?: number;
  readonly max?: number;
  readonly segments?: readonly ProgressSegment[];
}

export function Progress({ label, valueText, value = 0, max = 100, segments }: ProgressProps) {
  const safeMax = max > 0 ? max : 100;

  if (segments && segments.length > 0) {
    const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
    return (
      <div className="progress">
        <div className="progress__header">
          <span>{label}</span>
          {valueText ? <span className="tabular">{valueText}</span> : null}
        </div>
        <div className="progress__track" role="img" aria-label={valueText ? `${label}: ${valueText}` : label}>
          {segments.map((seg) => {
            const pct = total > 0 ? (Math.max(0, seg.value) / total) * 100 : 0;
            if (pct <= 0) return null;
            return (
              <div
                key={seg.id}
                className={`progress__segment progress__segment--${seg.tone}`}
                style={{ width: `${pct}%` }}
                title={`${seg.label}: ${Math.round(pct)}%`}
              />
            );
          })}
        </div>
      </div>
    );
  }

  const clamped = Math.min(safeMax, Math.max(0, value));
  const pct = (clamped / safeMax) * 100;

  return (
    <div className="progress">
      <div className="progress__header">
        <span>{label}</span>
        {valueText ? <span className="tabular">{valueText}</span> : null}
      </div>
      <div
        className="progress__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={clamped}
        aria-valuetext={valueText}
      >
        <div className="progress__fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
