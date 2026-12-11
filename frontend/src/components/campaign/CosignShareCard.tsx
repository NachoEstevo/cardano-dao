import { useState } from "react";

import { adaUnitForNetwork, formatAda, formatUtcDateTime, shortenHash } from "../../chain/format";
import { Badge, Button, Notice } from "../../ui";

export interface CosignShareBundle {
  readonly actionLabel: string;
  readonly txHash: string;
  readonly feeLovelace: bigint;
  readonly validUntilMs?: number;
  readonly cbor: string;
  readonly envelopeJson: string;
  readonly fragment: string | null;
  readonly fragmentError: string | null;
  readonly requiredApprovers: readonly string[];
  readonly signedApprovers: readonly string[];
  readonly missingApprovers: readonly string[];
}

export interface CosignShareCardProps {
  readonly bundle: CosignShareBundle;
  readonly network: string;
}

export function CosignShareCard({ bundle, network }: CosignShareCardProps) {
  const [copiedMode, setCopiedMode] = useState<"json" | "link" | null>(null);
  const unit = adaUnitForNetwork(network);

  const fullCosignLink =
    bundle.fragment && typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}${bundle.fragment}`
      : bundle.fragment;

  const copyText = async (value: string, mode: "json" | "link") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      // Clipboard API may be blocked in restricted contexts.
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([bundle.envelopeJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `cardao-${bundle.txHash.slice(0, 12)}.cardao-tx.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="preview-box stack-md">
      <Notice
        tone="success"
        title={`${bundle.actionLabel} built for multi-approver cosigning`}
      >
        <p>
          Share the JSON envelope or cosign link with the remaining approvers. Every approver
          independently verifies the raw CBOR against the live on-chain campaign before signing.
        </p>
      </Notice>

      <dl className="kv-list">
        <dt>Tx hash</dt>
        <dd className="mono" title={bundle.txHash}>
          {shortenHash(bundle.txHash, 14, 12)}
        </dd>
        <dt>Network fee</dt>
        <dd className="tabular">{formatAda(bundle.feeLovelace, { unit })} (paid by initiator)</dd>
        {bundle.validUntilMs !== undefined ? (
          <>
            <dt>Valid until</dt>
            <dd className="tabular">{formatUtcDateTime(bundle.validUntilMs)}</dd>
          </>
        ) : null}
        <dt>Signatures</dt>
        <dd className="tabular">
          {bundle.signedApprovers.length} of {bundle.requiredApprovers.length} required approvers
          signed
        </dd>
      </dl>

      <div className="approver-list">
        {bundle.requiredApprovers.map((hash) => {
          const isSigned = bundle.signedApprovers.includes(hash);
          return (
            <div key={hash} className="approver-row">
              <span className="mono" title={hash}>
                {shortenHash(hash, 12, 10)}
              </span>
              <Badge tone={isSigned ? "success" : "warning"}>
                {isSigned ? "Signed" : "Awaiting signature"}
              </Badge>
            </div>
          );
        })}
      </div>

      {bundle.fragmentError ? (
        <Notice tone="warning" title="Cosign URL exceeds shareable link size">
          <p>{bundle.fragmentError}</p>
        </Notice>
      ) : null}

      <div className="row-actions">
        <Button
          variant="primary"
          size="sm"
          onClick={() => void copyText(bundle.envelopeJson, "json")}
        >
          {copiedMode === "json" ? "Copied JSON envelope" : "Copy JSON envelope"}
        </Button>

        {fullCosignLink ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void copyText(fullCosignLink, "link")}
          >
            {copiedMode === "link" ? "Copied cosign link" : "Copy cosign link"}
          </Button>
        ) : null}

        <Button variant="secondary" size="sm" onClick={handleDownloadJson}>
          Download .json
        </Button>

        {bundle.fragment ? (
          <a className="btn btn--ghost btn--sm" href={bundle.fragment}>
            Open in Cosign Inspector
          </a>
        ) : null}
      </div>
      <span className="sr-only" role="status">
        {copiedMode === "json"
          ? "JSON envelope copied to clipboard."
          : copiedMode === "link"
            ? "Cosign link copied to clipboard."
            : ""}
      </span>
    </div>
  );
}
