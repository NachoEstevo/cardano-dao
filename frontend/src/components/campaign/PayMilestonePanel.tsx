import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { adaUnitForNetwork, formatAda, formatFeePercent, shortenAddress } from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import { Button } from "../../ui";
import { signPartialTx, verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import { ApproverPicker, initialApprovers } from "./ApproverPicker";
import {
  computeMilestoneSchedule,
  MAX_EVIDENCE_BYTES,
  resolveCosignNetwork,
  validateEvidenceInput,
} from "./campaignViewModel";
import { CosignShareCard, type CosignShareBundle } from "./CosignShareCard";
import { EvidenceReview, useEvidenceReview } from "./EvidenceReview";
import { AddressText, Receipt, ReceiptRow } from "./Receipt";
import type { CampaignTx } from "./useCampaignTx";

export interface PayMilestonePanelProps {
  readonly live: LiveCampaign;
  readonly protocol: CampaignProtocol;
  readonly referenceScriptHint?: ReferenceScriptLocation;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly nowMs: number;
  readonly onOpenWalletDialog: () => void;
  readonly tx: CampaignTx;
  /** Status of the transaction, shown under the button that sends it. */
  readonly children?: ReactNode;
}

export function PayMilestonePanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  nowMs,
  onOpenWalletDialog,
  tx,
  children,
}: PayMilestonePanelProps) {
  const { terms } = live.campaign;
  const unit = adaUnitForNetwork(providerPlan.network);
  const schedule = useMemo(() => computeMilestoneSchedule(live.campaign, nowMs), [live.campaign, nowMs]);
  const next = schedule.find((m) => m.status === "next") ?? null;

  const [evidence, setEvidence] = useState("");
  const [evidenceTouched, setEvidenceTouched] = useState(false);
  const [selectedApprovers, setSelectedApprovers] = useState<string[]>(() =>
    initialApprovers(terms.approvers, terms.quorum, wallet.session?.paymentKeyHash ?? null),
  );
  const [shareBundle, setShareBundle] = useState<CosignShareBundle | null>(null);
  const evidenceCheck = validateEvidenceInput(evidence, live.campaign.evidence);
  const delivery = useEvidenceReview(
    evidenceCheck.error ? "" : evidence,
    `${live.id}:${next?.index}:${wallet.session?.paymentKeyHash}`,
  );

  if (!next) return null;

  const isLastMilestone = next.index === terms.milestones.length - 1;
  const remainingCampaignLovelace = live.lovelace - next.grossLovelace;
  const approverCountValid = selectedApprovers.length === terms.quorum;
  const myKeyHashes = new Set<string>([
    ...(wallet.session?.paymentKeyHash ? [wallet.session.paymentKeyHash.toLowerCase()] : []),
    ...(wallet.session?.paymentKeyHashes ?? []).map((h) => h.toLowerCase()),
  ]);
  const canSubmitDirectly =
    terms.quorum === 1 && selectedApprovers[0] !== undefined && myKeyHashes.has(selectedApprovers[0]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (tx.locked) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    setEvidenceTouched(true);
    if (evidenceCheck.error || !delivery.ready || !approverCountValid) return;
    const summary = {
      what: `Milestone ${next.number} payment of ${formatAda(next.developerLovelace, { unit })}`,
      to: `the developer, ${shortenAddress(terms.developer, 12, 8)}`,
    };
    if (session.isWrongNetwork) {
      tx.report({ phase: "failed", error: mapChainError(new Error("NETWORK_MISMATCH")), summary });
      return;
    }
    if (session.isPureCosigner) {
      tx.report({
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
    tx.report({
      phase: "building",
      label: "Reading the latest state of the campaign.",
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
        tx.report({
          phase: "awaiting-signature",
          label: `Approve the payment in ${session.walletName}. You also pay a network fee of ${formatAda(built.summary.fee, { unit })}.`,
          summary,
        });
        await built.built.sign({ signers: [session.api], partial: false });

        tx.report(await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: tx.report }));
        return;
      }

      // Multi-approver (or third-party payer) cosign flow: partial sign and merge witness.
      tx.report({
        phase: "awaiting-signature",
        label: `Sign in ${session.walletName}. Your wallet covers the network fee of ${formatAda(built.summary.fee, { unit })}.`,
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

      tx.report({
        phase: "signed",
        txHash: built.txHash,
        feeLovelace: built.summary.fee,
        note: status.missing.length === 0
          ? "All required approvals are in. Open this transaction in Sign a payment to send it."
          : `${status.signed.length} of ${status.required.length} required approvals. Send this to the next approver. Each signer passes on the updated copy.`,
        summary,
      });
      setShareBundle({
        txHash: built.txHash,
        validUntilMs: built.summary.validUntil,
        envelopeJson,
        fragment,
        fragmentError,
        requiredApprovers: status.required,
        signedApprovers: status.signed,
        missingApprovers: status.missing,
      });
    } catch (err) {
      tx.report({ phase: "failed", error: mapChainError(err), summary });
    }
  };

  return (
    <form className="action" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <div className="field">
        <div className="field__meta-row">
          <label className="field__label" htmlFor="pay-evidence-input">
            Link to the delivery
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
          disabled={tx.locked}
          onChange={(e) => setEvidence(e.target.value)}
          onBlur={() => setEvidenceTouched(true)}
          aria-invalid={evidenceTouched && Boolean(evidenceCheck.error) ? true : undefined}
          aria-describedby={
            evidenceTouched && evidenceCheck.error
              ? "pay-evidence-error pay-evidence-counter"
              : "pay-evidence-hint pay-evidence-counter"
          }
          placeholder="https://github.com/org/repo/releases/tag/v1.0"
        />
        {evidenceTouched && evidenceCheck.error ? (
          <p id="pay-evidence-error" className="field__error" role="alert">
            {evidenceCheck.error}
          </p>
        ) : (
          <p id="pay-evidence-hint" className="field__hint">
            Recorded on chain for everyone to check.
          </p>
        )}
        <EvidenceReview review={delivery} disabled={tx.locked} />
      </div>

      <ApproverPicker
        approvers={terms.approvers}
        quorum={terms.quorum}
        selected={selectedApprovers}
        myKeyHashes={myKeyHashes}
        disabled={tx.locked}
        onChange={setSelectedApprovers}
      />

      <Receipt label="Before you sign">
        <ReceiptRow label="Developer">
          <AddressText address={terms.developer} />
        </ReceiptRow>
        <ReceiptRow label="Developer gets">
          {formatAda(next.developerLovelace, { unit })}
        </ReceiptRow>
        <ReceiptRow label={`Protocol fee, ${formatFeePercent(terms.fee)}`}>
          {formatAda(next.protocolFeeLovelace, { unit })}
        </ReceiptRow>
        {isLastMilestone ? (
          <ReceiptRow label="Reserve back to the sponsor">
            {formatAda(terms.reserve, { unit })}
          </ReceiptRow>
        ) : (
          <ReceiptRow label="Stays in the campaign">
            {formatAda(remainingCampaignLovelace, { unit })}
          </ReceiptRow>
        )}
      </Receipt>

      <div className="action__go">
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="btn--block"
          loading={tx.busyLabel !== null}
          disabled={
            !approverCountValid ||
            !delivery.ready ||
            tx.locked ||
            wallet.session?.isWrongNetwork === true
          }
        >
          {tx.busyLabel ??
            (canSubmitDirectly
              ? `Pay ${formatAda(next.developerLovelace, { unit })}`
              : "Sign and get a link for approvers")}
        </Button>
      </div>

      {children}

      {shareBundle ? <CosignShareCard bundle={shareBundle} /> : null}
    </form>
  );
}
