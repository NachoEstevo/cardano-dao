import type { ReactNode } from "react";

import type { ResolvedProtocolState } from "../chain/protocol";
import { Button, Notice } from "../ui";
import type { MappedError } from "../wallet/errors";
import { Empty } from "./Empty";
import { Scene } from "./tower/Scene";

const GHOSTS = ["quill", "delta", "fable"] as const;

/** Empty lots that stand in for campaigns while the chain answers. */
export function PlotsLoading({ label = "Reading campaigns from the chain" }: { readonly label?: string }) {
  return (
    <div className="plots plots--loading" role="status">
      <span className="sr-only">{label}</span>
      {GHOSTS.map((seed) => (
        <div key={seed} className="plot" aria-hidden="true">
          <Scene
            className="plot__scene"
            spec={{ seed, shares: [4, 3, 3], funded: 0, paid: 0 }}
          />
        </div>
      ))}
    </div>
  );
}

/** Why nothing can be sent to the contracts. `children` says what waits for their deployment. */
export function ContractsNotice({ protocolState, children }: {
  readonly protocolState: ResolvedProtocolState;
  readonly children: ReactNode;
}) {
  if (protocolState.status === "ready" || protocolState.status === "loading") return null;
  if (protocolState.status === "error" && protocolState.message.startsWith("Failed to fetch dynamically imported module")) {
    const reload = () => {
      if (window.confirm("Reload this page? Any unsaved changes will be lost.")) window.location.reload();
    };
    return (
      <Notice
        tone="danger"
        title="The app could not finish loading"
        action={<Button size="sm" onClick={reload}>Reload page</Button>}
      >
        <p>Check your connection and copy any unsaved work before reloading.</p>
      </Notice>
    );
  }
  return protocolState.status === "undeployed" ? (
    <Notice tone="warning" title="Preprod deployment pending">
      <p>{children}</p>
    </Notice>
  ) : (
    <Notice tone="danger" title="The contracts could not be loaded">
      <p>{protocolState.message}</p>
    </Notice>
  );
}

export interface ChainProblemProps {
  readonly protocolState: ResolvedProtocolState;
  readonly error: MappedError | null;
  readonly onRetry: () => void;
  readonly retrying?: boolean;
}

/** Why campaigns cannot be listed. An outage is never shown as an empty list. */
export function ChainProblem({ protocolState, error, onRetry, retrying = false }: ChainProblemProps) {
  if (protocolState.status === "undeployed") {
    return (
      <Empty
        title="Preprod deployment pending"
        action={
          <a className="btn btn--primary btn--md" href="#worked-example">
            See worked example
          </a>
        }
      >
        Campaigns show up here once the contracts are deployed.
      </Empty>
    );
  }
  if (protocolState.status !== "ready" && protocolState.status !== "loading") {
    return <ContractsNotice protocolState={protocolState}>{null}</ContractsNotice>;
  }
  if (error === null) return null;
  return (
    <Notice
      tone="danger"
      title={error.title}
      action={
        <Button variant="secondary" size="sm" onClick={onRetry} loading={retrying}>
          Retry
        </Button>
      }
    >
      <p>Live campaign count is unavailable. {error.message}</p>
      <p>{error.action}</p>
    </Notice>
  );
}
