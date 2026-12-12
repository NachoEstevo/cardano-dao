import { useRef, useState, type KeyboardEvent } from "react";

import {
  formatAda,
  formatAdaNumber,
  WORKED_EXAMPLE_OUTCOMES,
  WORKED_EXAMPLE_SPEC,
  type WorkedExampleOutcome,
} from "../chain/format";
import { Table, type TableColumn } from "../ui";
import { getNextTabIndex } from "../ui/tabs";
import { Scene } from "./tower/Scene";

const COLUMNS: readonly TableColumn<WorkedExampleOutcome>[] = [
  { key: "label", header: "What happened", render: (row) => row.label },
  {
    key: "developer",
    header: "Developer",
    numeric: true,
    render: (row) => formatAdaNumber(row.developerLovelace),
  },
  {
    key: "protocol",
    header: "Protocol 2%",
    numeric: true,
    render: (row) => formatAdaNumber(row.protocolLovelace),
  },
  {
    key: "ana",
    header: "Back to Ana",
    numeric: true,
    render: (row) => formatAdaNumber(row.anaRefundLovelace),
  },
  {
    key: "bruno",
    header: "Back to Bruno",
    numeric: true,
    render: (row) => formatAdaNumber(row.brunoRefundLovelace),
  },
];

const ENDINGS: Record<
  WorkedExampleOutcome["id"],
  { readonly name: string; readonly funded: number; readonly paid: number }
> = {
  "funding-shortfall": { name: "Goal missed", funded: 0.99, paid: 0 },
  "first-milestone-missed": { name: "Milestone 1 missed", funded: 1, paid: 0 },
  "second-milestone-missed": { name: "Milestone 2 missed", funded: 1, paid: 1 },
  "both-paid": { name: "All delivered", funded: 1, paid: 2 },
};

export function WorkedExampleSection({ receiptLink }: { receiptLink: string }) {
  // This ending shows a payment and a refund at once.
  const [selectedId, setSelectedId] = useState<WorkedExampleOutcome["id"]>(
    "second-milestone-missed",
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const active =
    WORKED_EXAMPLE_OUTCOMES.find((outcome) => outcome.id === selectedId) ??
    WORKED_EXAMPLE_OUTCOMES[0]!;
  const { funded, paid } = ENDINGS[active.id];
  const pricePerUnit = WORKED_EXAMPLE_SPEC.unitPriceLovelace;
  const shares = [
    { id: "developer", label: "Developer", lovelace: active.developerLovelace },
    { id: "ana", label: "Back to Ana", lovelace: active.anaRefundLovelace },
    { id: "bruno", label: "Back to Bruno", lovelace: active.brunoRefundLovelace },
    { id: "protocol", label: "Protocol fee", lovelace: active.protocolLovelace },
  ];

  return (
    <section
      id="worked-example"
      className="container example"
      aria-labelledby="worked-example-title"
      tabIndex={-1}
    >
      <Scene
        className="example__scene"
        spec={{ seed: "cobalt", shares: [3, 7], funded, paid, due: paid < 2 }}
      />

      <div className="example__story">
        <h2 id="worked-example-title" className="page__title">
          Follow the money
        </h2>
        <p className="lede">
          Ana paid {formatAdaNumber(pricePerUnit * BigInt(active.anaUnits))} tADA and Bruno{" "}
          {formatAdaNumber(pricePerUnit * BigInt(active.brunoUnits))}. Pick an ending.
        </p>

        <div className="filter-bar" role="tablist" aria-label="Worked example outcomes">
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
                className="filter"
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
                {ENDINGS[outcome.id].name}
              </button>
            );
          })}
        </div>

        <div id="worked-example-panel" role="tabpanel" aria-labelledby={`worked-tab-${active.id}`}>
          <dl className="example__shares">
            {shares.map(({ id, label, lovelace }) => (
              <div key={id} className="example__share" data-empty={lovelace === 0n || undefined}>
                <dt>{label}</dt>
                <dd className="figure">{formatAdaNumber(lovelace)}</dd>
              </div>
            ))}
          </dl>
        </div>

        {active.id === "second-milestone-missed" && (
          <a className="link" href={receiptLink}>Verify this outcome on Preprod</a>
        )}
        <details className="more">
          <summary>All four endings</summary>
          <div className="more__body">
            <Table
              ariaLabel="Worked example outcomes table"
              columns={COLUMNS}
              rows={WORKED_EXAMPLE_OUTCOMES}
              getRowKey={(row) => row.id}
              activeRowKey={active.id}
              caption={`Amounts in tADA. The fee is 0% to 5% of each payment, fixed at creation and waived below ${formatAda(2_000_000n)}. Refunds pay none.`}
            />
          </div>
        </details>
      </div>
    </section>
  );
}
