import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { BuiltCampaignTx, CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { adaUnitForNetwork, formatAda } from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import { Button } from "../../ui";
import { signPartialTx, verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import { Avatar } from "../Avatar";
import { computeCampaignOverview } from "../CampaignCard";
import { ApproverPicker, initialApprovers } from "./ApproverPicker";
import { computeRefundPreview, resolveCosignNetwork } from "./campaignViewModel";
import { CosignShareCard, type CosignShareBundle } from "./CosignShareCard";
import { AddressText, Receipt, ReceiptRow } from "./Receipt";
import type { CampaignTx } from "./useCampaignTx";

export interface RefundPanelProps {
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

export function RefundPanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  nowMs,
  onOpenWalletDialog,
  tx,
  children,
}: RefundPanelProps) {
  const { terms } = live.campaign;
  const unit = adaUnitForNetwork(providerPlan.network);
  const overview = useMemo(() => computeCampaignOverview(live.campaign, nowMs), [live.campaign, nowMs]);
  const refundPreview = useMemo(() => computeRefundPreview(live.campaign), [live.campaign]);

  const isDue = overview.stage.kind === "refund-due";
  const myKeyHash = wallet.session?.paymentKeyHash?.toLowerCase() ?? null;
  const myKeyHashes = new Set<string>([
    ...(myKeyHash ? [myKeyHash] : []),
    ...(wallet.session?.paymentKeyHashes ?? []).map((h) => h.toLowerCase()),
  ]);

  const [selectedApprovers, setSelectedApprovers] = useState<string[]>(() =>
    initialApprovers(terms.approvers, terms.quorum, myKeyHash),
  );

  const [quote, setQuote] = useState<BuiltCampaignTx | null>(null);
  const quoted = isDue && quote && (quote.summary.validUntil == null || quote.summary.validUntil > nowMs) ? quote : null;

  const [shareBundle, setShareBundle] = useState<CosignShareBundle | null>(null);

  if (overview.stage.kind === "completed") return null;

  const approverCountValid = selectedApprovers.length === terms.quorum;
  const canSubmitEarlyDirectly =
    terms.quorum === 1 && selectedApprovers[0] !== undefined && myKeyHashes.has(selectedApprovers[0]);

  const payouts = refundPreview.rows.filter((row) => row.role === "Contributor refund");
  const people =
    payouts.length === 1 ? "1 contributor" : `${payouts.length.toLocaleString("en-US")} contributors`;
  const total = formatAda(refundPreview.totalContributorRefundLovelace, { unit });

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (tx.locked) return;
    if (!isDue && !approverCountValid) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    const summary = { what: `Refund of ${total}`, to: people };
    if (session.isWrongNetwork) {
      tx.report({ phase: "failed", error: mapChainError(new Error("NETWORK_MISMATCH")), summary });
      return;
    }
    if (session.isPureCosigner) {
      tx.report({
        phase: "failed",
        error: mapChainError(
          new Error("INSUFFICIENT_FUNDS: submitting a refund requires tADA for the network fee and collateral."),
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

      const built = quoted ?? await offchain.buildRefundTx({
        provider,
        network,
        protocol,
        payer: session.api,
        live,
        approvers: isDue ? undefined : selectedApprovers,
        referenceScriptHint,
      });

      if (isDue && !quoted) {
        setQuote(built);
        tx.report({ phase: "idle" });
        return;
      }
      setQuote(null);
      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });

      if (isDue || canSubmitEarlyDirectly) {
        tx.report({
          phase: "awaiting-signature",
          label: `Approve the refund in ${session.walletName}. You pay only the network fee of ${formatAda(built.summary.fee, { unit })}.`,
          summary,
        });
        await built.built.sign({ signers: [session.api], partial: false });

        tx.report(await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: tx.report }));
        return;
      }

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
        note: `${status.signed.length} of ${status.required.length} approvers have signed. Send the link below to the rest.`,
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
      setQuote(null);
      tx.report({ phase: "failed", error: mapChainError(err), summary });
    }
  };

  return (
    <form className="action" onSubmit={(e) => void handleSubmit(e)} noValidate>
      {isDue ? null : (
        <ApproverPicker
          approvers={terms.approvers}
          quorum={terms.quorum}
          selected={selectedApprovers}
          myKeyHashes={myKeyHashes}
          disabled={tx.locked}
          onChange={setSelectedApprovers}
        />
      )}

      <Receipt label="Before you sign">
        <ReceiptRow label={`Back to ${people}`}>{total}</ReceiptRow>
        <ReceiptRow label="Reserve back to the sponsor">
          {formatAda(refundPreview.sponsorReserveLovelace, { unit })}
        </ReceiptRow>
        {isDue && <ReceiptRow label="Network fee you pay">{quoted ? formatAda(quoted.summary.fee, { unit }) : "Shown before signing"}</ReceiptRow>}
      </Receipt>

      {payouts.length > 0 ? (
        <details className="more">
          <summary>Who gets what</summary>
          <ul className="people more__body">
            {payouts.map((row) => (
              <li key={row.outputIndex} className="people__row">
                <Avatar seed={row.address} size={32} />
                <AddressText address={row.address} />
                <span className="people__value tabular">{formatAda(row.lovelace, { unit })}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="action__go">
        <Button
          type="submit"
          variant={isDue ? "primary" : "danger"}
          size="lg"
          className="btn--block"
          loading={tx.busyLabel !== null}
          disabled={
            (!isDue && !approverCountValid) ||
            tx.locked ||
            wallet.session?.isWrongNetwork === true
          }
        >
          {tx.busyLabel ??
            (isDue ? (quoted ? `Sign refund in ${wallet.session?.walletName}` : "Review refund and fee")
              : canSubmitEarlyDirectly
              ? `Refund ${total}`
              : "Sign and get a link for approvers")}
        </Button>
      </div>
      {isDue ? (
        <p className="field__hint">Anyone can send it. You only pay the network fee.</p>
      ) : null}

      {children}

      {shareBundle ? <CosignShareCard bundle={shareBundle} /> : null}
    </form>
  );
}
