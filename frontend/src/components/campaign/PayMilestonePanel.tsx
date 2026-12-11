import { useMemo, useState, type FormEvent } from "react";
import type { CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatFeePercent,
  formatUtcDateTime,
  shortenAddress,
  shortenHash,
} from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import { Badge, Button, Card, TxStatus, type TxLifecycleState, type TxReceipt } from "../../ui";
import { signPartialTx, verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import {
  computeMilestoneSchedule,
  MAX_EVIDENCE_BYTES,
  resolveCosignNetwork,
  validateEvidenceInput,
} from "./campaignViewModel";
import { CosignShareCard, type CosignShareBundle } from "./CosignShareCard";

export interface PayMilestonePanelProps {
  readonly live: LiveCampaign;
  readonly protocol: CampaignProtocol;
  readonly referenceScriptHint?: ReferenceScriptLocation;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly nowMs: number;
  readonly onOpenWalletDialog: () => void;
  readonly onCampaignUpdated: (receipt: TxReceipt) => void;
}

function initialSelectedApprovers(
  approvers: readonly string[],
  quorum: number,
  myKeyHash: string | null,
): string[] {
  const normalized = approvers.map((h) => h.toLowerCase());
  const chosen: string[] = [];
  if (myKeyHash && normalized.includes(myKeyHash.toLowerCase())) {
    chosen.push(myKeyHash.toLowerCase());
  }
  for (const hash of normalized) {
    if (chosen.length >= quorum) break;
    if (!chosen.includes(hash)) chosen.push(hash);
  }
  return chosen;
}

export function PayMilestonePanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  nowMs,
  onOpenWalletDialog,
  onCampaignUpdated,
}: PayMilestonePanelProps) {
  const { terms } = live.campaign;
  const unit = adaUnitForNetwork(providerPlan.network);
  const schedule = useMemo(() => computeMilestoneSchedule(live.campaign, nowMs), [live.campaign, nowMs]);
  const next = schedule.find((m) => m.status === "next") ?? null;

  const [evidence, setEvidence] = useState("");
  const [evidenceTouched, setEvidenceTouched] = useState(false);
  const [selectedApprovers, setSelectedApprovers] = useState<string[]>(() =>
    initialSelectedApprovers(terms.approvers, terms.quorum, wallet.session?.paymentKeyHash ?? null),
  );
  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });
  const [shareBundle, setShareBundle] = useState<CosignShareBundle | null>(null);

  if (!next) return null;

  const isLastMilestone = next.index === terms.milestones.length - 1;
  const remainingCampaignLovelace = live.lovelace - next.grossLovelace;
  const evidenceCheck = validateEvidenceInput(evidence, live.campaign.evidence);
  const approverCountValid = selectedApprovers.length === terms.quorum;
  const myKeyHashes = new Set<string>([
    ...(wallet.session?.paymentKeyHash ? [wallet.session.paymentKeyHash.toLowerCase()] : []),
    ...(wallet.session?.paymentKeyHashes ?? []).map((h) => h.toLowerCase()),
  ]);
  const canSubmitDirectly =
    terms.quorum === 1 && selectedApprovers[0] !== undefined && myKeyHashes.has(selectedApprovers[0]);

  const isBusy =
    txState.phase === "building" ||
    txState.phase === "awaiting-signature" ||
    txState.phase === "submitting" ||
    txState.phase === "confirming";
  const submissionPending = txState.phase === "submitted" || txState.phase === "submission-uncertain";

  const toggleApprover = (hash: string) => {
    const lower = hash.toLowerCase();
    setSelectedApprovers((prev) => {
      if (prev.includes(lower)) {
        return prev.filter((item) => item !== lower);
      }
      if (prev.length >= terms.quorum) {
        return [...prev.slice(1), lower];
      }
      return [...prev, lower];
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setEvidenceTouched(true);
    if (isBusy || submissionPending || evidenceCheck.error || !approverCountValid) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    const amount = formatAda(next.developerLovelace, { unit });
    const summary = {
      what: `Milestone ${next.number} payment of ${amount}`,
      to: `the developer, ${shortenAddress(terms.developer, 12, 8)}`,
    };
    if (session.isWrongNetwork) {
      setTxState({ phase: "failed", error: mapChainError(new Error("NETWORK_MISMATCH")), summary });
      return;
    }
    if (session.isPureCosigner) {
      setTxState({
        phase: "failed",
        error: mapChainError(
          new Error(
            "INSUFFICIENT_FUNDS: building a new Pay transaction requires a wallet with tADA for fees and collateral. Pure cosigners should open the cosign link sent by the initiator.",
          ),
        ),
        summary,
      });
      return;
    }

    setShareBundle(null);
    setTxState({
      phase: "building",
      label: `Building Milestone ${next.number} payment transaction...`,
      summary,
    });

    try {
      const { provider, offchain, network } = await loadCampaignChain(providerPlan, session);

      const built = await offchain.buildPayTx({
        provider,
        network,
        protocol,
        payer: session.api,
        live,
        evidence,
        approvers: selectedApprovers,
        referenceScriptHint,
      });

      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });

      if (canSubmitDirectly) {
        setTxState({
          phase: "awaiting-signature",
          label: `Approve Milestone ${next.number} payout (${amount} to developer) in ${session.walletName}.`,
          summary,
        });
        await built.built.sign({ signers: [session.api], partial: false });

        const receipt = await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: setTxState });
        setTxState(receipt);
        if (receipt.phase === "confirmed") onCampaignUpdated(receipt);
        return;
      }

      // Multi-approver (or third-party payer) cosign flow: partial sign and merge witness.
      setTxState({
        phase: "awaiting-signature",
        label: `Partially sign Milestone ${next.number} payout in ${session.walletName} (covers fee, collateral, and your approver signature if selected).`,
        summary,
      });
      const witnessHex = await signPartialTx(session.api, built.cbor);
      const mergedCbor = await offchain.acceptFeePayerWitness(built.built, witnessHex);
      const status = await offchain.missingApprovers({
        tx: mergedCbor,
        approvers: terms.approvers,
      });

      const cosignNet = resolveCosignNetwork(
        providerPlan.network,
        providerPlan.kind === "devnet",
      );
      const envelopeJson = offchain.encodeCosignEnvelope({
        v: 1,
        network: cosignNet,
        cbor: mergedCbor,
      });

      let fragment: string | null = null;
      let fragmentError: string | null = null;
      try {
        fragment = offchain.encodeCosignFragment(mergedCbor);
      } catch (fragErr) {
        fragmentError =
          fragErr instanceof Error ? fragErr.message : "Transaction is too large for a URL link.";
      }

      setTxState({
        phase: "signed",
        txHash: built.txHash,
        feeLovelace: built.summary.fee,
        note: `Partially signed (${status.signed.length} of ${status.required.length} approvers). Share below to collect remaining signatures.`,
        summary,
      });
      setShareBundle({
        actionLabel: `Milestone ${next.number} payout`,
        txHash: built.txHash,
        feeLovelace: built.summary.fee,
        validUntilMs: built.summary.validUntil,
        cbor: mergedCbor,
        envelopeJson,
        fragment,
        fragmentError,
        requiredApprovers: status.required,
        signedApprovers: status.signed,
        missingApprovers: status.missing,
      });
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err), summary });
    }
  };

  return (
    <Card
      title={`Pay Milestone ${next.number}`}
      subtitle={`Deadline ${formatUtcDateTime(next.deadlineMs)} · Requires ${terms.quorum} of ${terms.approvers.length} approvers`}
    >
      <form className="stack-md" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="field">
          <div className="field__meta-row">
            <label className="field__label" htmlFor="pay-evidence-input">
              Delivery evidence (UTF-8, recorded on chain)
            </label>
            <span
              id="pay-evidence-counter"
              className={
                evidenceCheck.bytes > MAX_EVIDENCE_BYTES
                  ? "field__counter field__counter--over"
                  : "field__counter"
              }
            >
              {evidenceCheck.bytes} / {MAX_EVIDENCE_BYTES} bytes
            </span>
          </div>
          <input
            id="pay-evidence-input"
            className="field__input"
            type="text"
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
            onBlur={() => setEvidenceTouched(true)}
            aria-describedby={
              evidenceTouched && evidenceCheck.error
                ? "pay-evidence-error pay-evidence-counter"
                : "pay-evidence-hint pay-evidence-counter"
            }
            aria-invalid={evidenceTouched && Boolean(evidenceCheck.error) ? true : undefined}
            placeholder="https://github.com/org/repo/releases/tag/v1.0"
          />
          {evidenceTouched && evidenceCheck.error ? (
            <p id="pay-evidence-error" className="field__error" role="alert">
              {evidenceCheck.error}
            </p>
          ) : (
            <p id="pay-evidence-hint" className="field__hint">
              1 to 128 UTF-8 bytes, distinct from earlier milestone evidence.
            </p>
          )}
        </div>

        <fieldset className="fieldset-plain stack-sm">
          <legend className="sr-only">
            Choose exact {terms.quorum} {terms.quorum === 1 ? "approver" : "approvers"} to sign this
            transaction
          </legend>
          <div className="field__meta-row">
            <span className="field__label" aria-hidden="true">
              Choose exact {terms.quorum}{" "}
              {terms.quorum === 1 ? "approver" : "approvers"} to sign this transaction
            </span>
            <span className="field__counter">
              {selectedApprovers.length} / {terms.quorum} selected
            </span>
          </div>
          <p className="field__hint">
            Cardano requires a signature from every listed required signer. Select the exact{" "}
            {terms.quorum} of {terms.approvers.length} approvers who will sign this payment.
          </p>
          <div className="approver-list">
            {terms.approvers.map((hash, idx) => {
              const lower = hash.toLowerCase();
              const checked = selectedApprovers.includes(lower);
              const isMine = myKeyHashes.has(lower);
              return (
                <div
                  key={lower}
                  className={checked ? "approver-row approver-row--selected" : "approver-row"}
                >
                  <label className="approver-row__label">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleApprover(lower)}
                    />
                    <span className="mono" title={lower}>
                      Approver #{idx + 1}: {shortenHash(lower, 12, 10)}
                    </span>
                  </label>
                  {isMine ? <Badge tone="info">Connected wallet</Badge> : null}
                </div>
              );
            })}
          </div>
          {!approverCountValid ? (
            <p className="field__error" role="alert">
              Select exactly {terms.quorum} approvers (currently {selectedApprovers.length}).
            </p>
          ) : null}
        </fieldset>

        <div className="preview-box" aria-label="Milestone payout split preview">
          <p className="card__title">Before you sign (exact on-chain outputs)</p>
          <dl className="kv-list">
            <dt>Output 0 ({isLastMilestone ? "Sponsor reserve" : "Campaign continues"})</dt>
            <dd className="tabular">
              {isLastMilestone
                ? `${formatAda(terms.reserve, { unit })} returned to ${shortenAddress(terms.sponsor, 12, 8)} (closes campaign)`
                : `${formatAda(remainingCampaignLovelace, { unit })} stays locked in campaign`}
            </dd>
            <dt>Output 1 (Developer)</dt>
            <dd className="tabular">
              {formatAda(next.developerLovelace, { unit })} to{" "}
              <span className="mono" title={terms.developer}>
                {shortenAddress(terms.developer, 12, 8)}
              </span>
            </dd>
            <dt>Output 2 (Protocol fee {formatFeePercent(terms.fee)})</dt>
            <dd className="tabular">
              {next.protocolFeeLovelace > 0n ? (
                <>
                  {formatAda(next.protocolFeeLovelace, { unit })} to{" "}
                  <span className="mono" title={terms.feeTo}>
                    {shortenAddress(terms.feeTo, 12, 8)}
                  </span>
                </>
              ) : (
                `0 ${unit} (rate ${formatFeePercent(terms.fee)}; waived below 2 ${unit})`
              )}
            </dd>
            <dt>Gross milestone value</dt>
            <dd className="tabular">{formatAda(next.grossLovelace, { unit })}</dd>
          </dl>
        </div>

        <div className="row-actions">
          {wallet.session ? (
            <Button
              type="submit"
              variant="primary"
              loading={isBusy}
              disabled={
                Boolean(evidenceCheck.error) ||
                !approverCountValid ||
                submissionPending ||
                wallet.session.isWrongNetwork
              }
            >
              {isBusy
                ? "Building..."
                : canSubmitDirectly
                  ? `Sign and pay Milestone ${next.number}`
                  : `Build and partially sign Milestone ${next.number}`}
            </Button>
          ) : (
            <Button type="button" variant="primary" onClick={onOpenWalletDialog}>
              Connect wallet to build payout
            </Button>
          )}
        </div>

        <TxStatus state={txState} plan={providerPlan} />

        {shareBundle ? <CosignShareCard bundle={shareBundle} network={providerPlan.network} /> : null}
      </form>
    </Card>
  );
}
