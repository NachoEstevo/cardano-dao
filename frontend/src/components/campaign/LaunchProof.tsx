import type { LaunchReceipt } from "cardao-build-off-chain";
import type { ProviderPlan } from "../../chain/config";
import { explorerTxUrl } from "../../chain/explorer";

export type LaunchProofState = "checking" | "unsupported" | "unverified" | LaunchReceipt;

export function LaunchProof({ proof, approvers, plan, onRetry }: {
  readonly proof: LaunchProofState;
  readonly approvers: readonly string[];
  readonly plan: ProviderPlan;
  readonly onRetry: () => void;
}) {
  if (proof === "checking") return <p role="status">Checking opening signatures against these terms…</p>;
  if (proof === "unsupported") return <p>Opening signatures are unverified on this deployment.</p>;
  if (proof === "unverified") return (
    <p role="status">
      We could not verify who signed these terms at launch.{" "}
      <button type="button" className="link" onClick={onRetry}>Retry verification</button>
    </p>
  );

  const { sponsorKey, developerKey, developerSigned, reviewersSigned } = proof;
  const keys = new Set([sponsorKey, developerKey, ...approvers]);
  const url = explorerTxUrl(plan, proof.opened);
  const sponsorOnly = proof.required.length === 1;
  return (
    <section className="stack-xs" aria-labelledby="launch-proof">
      <h2 id="launch-proof" className="section-title">Who signed these terms at launch?</h2>
      <p role="status">
        {sponsorKey === developerKey
          ? "One key signed for both sponsor and developer."
          : developerSigned
            ? "The sponsor and developer keys both signed."
            : <>{sponsorOnly ? "Only the sponsor key was required and signed." : "The sponsor key signed."}
              {" "}Developer acceptance is unverified.</>}
        {" "}{reviewersSigned.length} of {approvers.length} approval keys signed at launch.
        {reviewersSigned.includes(sponsorKey) && " This includes the sponsor key."}
        {developerKey !== sponsorKey && reviewersSigned.includes(developerKey) && " This includes the developer key."}
      </p>
      <details className="more">
        <summary>Opening transaction and keys</summary>
        <div className="more__body stack-xs">
          <p>Only required signatures count. Paying the fee alone does not show acceptance.
            One person can hold several keys. Launch signatures do not approve a payment.</p>
          {url && <a className="link" href={url} target="_blank" rel="noopener noreferrer">View opening transaction</a>}
          {[...keys].map(key => (
            <p key={key}>
              {[key === sponsorKey && "Sponsor", key === developerKey && "Developer",
                approvers.includes(key) && "Approver"].filter(Boolean).join(" / ")}
              {" · "}{proof.required.includes(key) ? "Signed" : "Signature not required"}<br />
              <code className="receipt-address">{key}</code>
            </p>
          ))}
        </div>
      </details>
    </section>
  );
}
