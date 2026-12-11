import { formatUtcDateTime, shortenHash } from "../../chain/format";
import { Button, CopyButton, Icon, Notice } from "../../ui";
import { Avatar } from "../Avatar";

export interface CosignShareBundle {
  readonly txHash: string;
  readonly validUntilMs?: number;
  readonly envelopeJson: string;
  readonly fragment: string | null;
  readonly fragmentError: string | null;
  readonly requiredApprovers: readonly string[];
  readonly signedApprovers: readonly string[];
  readonly missingApprovers: readonly string[];
}

export interface CosignShareCardProps {
  readonly bundle: CosignShareBundle;
}

export function CosignShareCard({ bundle }: CosignShareCardProps) {
  const fullCosignLink =
    bundle.fragment && typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}${bundle.fragment}`
      : bundle.fragment;

  const handleDownloadJson = () => {
    const blob = new Blob([bundle.envelopeJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `cardao-${bundle.txHash.slice(0, 12)}.cardao-tx.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const missing = bundle.missingApprovers.length;

  return (
    <section className="share" aria-label="Share with approvers">
      <h3 className="section-title">
        {missing === 1 ? "One signature to go" : `${missing} signatures to go`}
      </h3>
      <ul className="people">
        {bundle.requiredApprovers.map((hash) => {
          const isSigned = bundle.signedApprovers.includes(hash);
          return (
            <li key={hash} className="people__row">
              <Avatar seed={hash} size={32} />
              <span className="mono" title={hash}>
                {shortenHash(hash, 6, 6)}
              </span>
              <span className={isSigned ? "people__value badge badge--success" : "people__value badge"}>
                <Icon icon={isSigned ? "check" : "clock"} size={16} />
                {isSigned ? "Signed" : "Waiting"}
              </span>
            </li>
          );
        })}
      </ul>

      {bundle.fragmentError ? (
        <Notice tone="warning" title="Too large for a link">
          <p>{bundle.fragmentError} Send the file instead.</p>
        </Notice>
      ) : null}

      <div className="row-actions">
        {fullCosignLink ? (
          <>
            <CopyButton value={fullCosignLink} label="Copy link for approvers" variant="primary" size="md" />
            <button type="button" className="link" onClick={handleDownloadJson}>
              Download file
            </button>
          </>
        ) : (
          <>
            <Button variant="primary" onClick={handleDownloadJson}>
              Download file
            </Button>
            <CopyButton value={bundle.envelopeJson} label="Copy as text" size="md" />
          </>
        )}
      </div>

      <p className="field__hint">
        The last approver to sign sends it.
        {bundle.validUntilMs !== undefined
          ? ` Valid until ${formatUtcDateTime(bundle.validUntilMs)}.`
          : ""}
      </p>
    </section>
  );
}
