import { useRef, useState, type KeyboardEvent } from "react";

import {
  formatAdaNumber,
  getWorkedMilestones,
  WORKED_EXAMPLE_OUTCOMES,
  type WorkedExampleOutcome,
} from "../chain/format";
import { Progress, Table, type TableColumn } from "../ui";
import { getNextTabIndex } from "../ui/tabs";

const OUTCOME_COLUMNS: readonly TableColumn<WorkedExampleOutcome>[] = [
  {
    key: "label",
    header: "What happened",
    render: (row) => row.label,
  },
  {
    key: "developer",
    header: "Developer (tADA)",
    numeric: true,
    render: (row) => formatAdaNumber(row.developerLovelace),
  },
  {
    key: "protocol",
    header: "Protocol 2% (tADA)",
    numeric: true,
    render: (row) => formatAdaNumber(row.protocolLovelace),
  },
  {
    key: "ana",
    header: "Ana gets back (tADA)",
    numeric: true,
    render: (row) => formatAdaNumber(row.anaRefundLovelace),
  },
  {
    key: "bruno",
    header: "Bruno gets back (tADA)",
    numeric: true,
    render: (row) => formatAdaNumber(row.brunoRefundLovelace),
  },
];

export function WorkedExampleSection() {
  // Default to the partial-delivery scenario because it shows both a 2% fee payout
  // and a proportional refund (175 tADA to Ana, 525 tADA to Bruno).
  const [selectedId, setSelectedId] = useState<WorkedExampleOutcome["id"]>(
    "second-milestone-missed",
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const milestones = getWorkedMilestones();
  const m1 = milestones[0];
  const m2 = milestones[1];
  const active =
    WORKED_EXAMPLE_OUTCOMES.find((o) => o.id === selectedId) ?? WORKED_EXAMPLE_OUTCOMES[0]!;

  const segments = [
    {
      id: "dev",
      label: "Developer",
      value: Number(active.developerLovelace / 1_000_000n),
      tone: "dev" as const,
    },
    {
      id: "proto",
      label: "Protocol (2%)",
      value: Number(active.protocolLovelace / 1_000_000n),
      tone: "proto" as const,
    },
    {
      id: "ana",
      label: "Ana refund",
      value: Number(active.anaRefundLovelace / 1_000_000n),
      tone: "ana" as const,
    },
    {
      id: "bruno",
      label: "Bruno refund",
      value: Number(active.brunoRefundLovelace / 1_000_000n),
      tone: "bruno" as const,
    },
  ];

  return (
    <section
      id="worked-example"
      className="section"
      aria-labelledby="worked-example-title"
      tabIndex={-1}
    >
      <div className="container">
        <header className="section__header">
          <h2 id="worked-example-title" className="section__title">
            Exact payout and refund math for a 1,000 tADA campaign
          </h2>
          <p className="section__subtitle">
            Every number below follows the campaign specification directly. Select any outcome to
            inspect how pooled funds split between the developer, the 2% protocol fee, and
            proportional contributor refunds.
          </p>
        </header>

        <div className="spec-facts" aria-label="Campaign example terms">
          <div className="spec-fact">
            <span className="spec-fact__label">Units for sale</span>
            <span className="spec-fact__value">100 units at 10&nbsp;tADA</span>
            <span className="spec-fact__detail">1,000&nbsp;tADA funding goal</span>
          </div>
          <div className="spec-fact">
            <span className="spec-fact__label">Contributors</span>
            <span className="spec-fact__value">Ana 25, Bruno 75</span>
            <span className="spec-fact__detail">250&nbsp;tADA and 750&nbsp;tADA pooled</span>
          </div>
          <div className="spec-fact">
            <span className="spec-fact__label">Milestone 1 (3&nbsp;tADA/unit)</span>
            <span className="spec-fact__value">
              {m1 ? `${formatAdaNumber(m1.grossLovelace)}\u00A0tADA` : "300\u00A0tADA"}
            </span>
            <span className="spec-fact__detail">
              {m1
                ? `${formatAdaNumber(m1.developerLovelace)} developer + ${formatAdaNumber(m1.protocolFeeLovelace)} protocol`
                : "294 developer + 6 protocol"}
            </span>
          </div>
          <div className="spec-fact">
            <span className="spec-fact__label">Milestone 2 (7&nbsp;tADA/unit)</span>
            <span className="spec-fact__value">
              {m2 ? `${formatAdaNumber(m2.grossLovelace)}\u00A0tADA` : "700\u00A0tADA"}
            </span>
            <span className="spec-fact__detail">
              {m2
                ? `${formatAdaNumber(m2.developerLovelace)} developer + ${formatAdaNumber(m2.protocolFeeLovelace)} protocol`
                : "686 developer + 14 protocol"}
            </span>
          </div>
        </div>

        <div className="scenario-tabs" role="tablist" aria-label="Worked example outcomes">
          {WORKED_EXAMPLE_OUTCOMES.map((outcome, index) => {
            const isSelected = outcome.id === active.id;
            return (
              <button
                key={outcome.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={`worked-tab-${outcome.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls="worked-example-panel"
                tabIndex={isSelected ? 0 : -1}
                className="scenario-tab"
                onClick={() => setSelectedId(outcome.id)}
                onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
                  const nextIndex = getNextTabIndex(e.key, index, WORKED_EXAMPLE_OUTCOMES.length);
                  if (nextIndex === null) return;
                  e.preventDefault();
                  const nextOutcome = WORKED_EXAMPLE_OUTCOMES[nextIndex];
                  if (!nextOutcome) return;
                  setSelectedId(nextOutcome.id);
                  tabRefs.current[nextIndex]?.focus();
                }}
              >
                <span className="scenario-tab__meta">Outcome {index + 1}</span>
                <span className="scenario-tab__title">{outcome.label}</span>
              </button>
            );
          })}
        </div>

        <div
          id="worked-example-panel"
          className="outcome-stage"
          role="tabpanel"
          aria-labelledby={`worked-tab-${active.id}`}
        >
          <Progress
            label={`Distribution of ${formatAdaNumber(active.totalPooledLovelace)}\u00A0tADA pooled`}
            valueText={`${active.anaUnits + active.brunoUnits} of 100 units sold`}
            segments={segments}
          />

          <div className="outcome-metrics">
            <div className="outcome-metric outcome-metric--dev">
              <span className="outcome-metric__label">Developer receives</span>
              <span className="outcome-metric__value">
                {formatAdaNumber(active.developerLovelace)}&nbsp;tADA
              </span>
            </div>
            <div className="outcome-metric outcome-metric--proto">
              <span className="outcome-metric__label">Protocol fee (2%)</span>
              <span className="outcome-metric__value">
                {formatAdaNumber(active.protocolLovelace)}&nbsp;tADA
              </span>
            </div>
            <div className="outcome-metric outcome-metric--ana">
              <span className="outcome-metric__label">
                Ana refund ({active.anaUnits} units)
              </span>
              <span className="outcome-metric__value">
                {formatAdaNumber(active.anaRefundLovelace)}&nbsp;tADA
              </span>
            </div>
            <div className="outcome-metric outcome-metric--bruno">
              <span className="outcome-metric__label">
                Bruno refund ({active.brunoUnits} units)
              </span>
              <span className="outcome-metric__value">
                {formatAdaNumber(active.brunoRefundLovelace)}&nbsp;tADA
              </span>
            </div>
          </div>

          <p className="outcome-summary">{active.summary}</p>
        </div>

        <Table
          ariaLabel="Worked example outcomes table"
          columns={OUTCOME_COLUMNS}
          rows={WORKED_EXAMPLE_OUTCOMES}
          getRowKey={(row) => row.id}
          activeRowKey={active.id}
          caption="Amounts are in tADA. The technical reserve and network fees are separate; the reserve returns to the sponsor when the campaign closes. Refunds pay zero protocol fee."
        />
      </div>
    </section>
  );
}
