import { useMemo, useState, type FormEvent } from "react";
import type { CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatUtcDateTime,
  shortenAddress,
  shortenHash,
} from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import {
  Badge,
  Button,
  Card,
  Notice,
  Table,
  TxStatus,
  type TableColumn,
  type TxLifecycleState,
  type TxReceipt,
} from "../../ui";
import { signPartialTx, verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import { computeCampaignOverview } from "../CampaignCard";
import {
  computeRefundPreview,
  resolveCosignNetwork,
  type RefundPayoutRow,
} from "./campaignViewModel";
import { CosignShareCard, type CosignShareBundle } from "./CosignShareCard";

export interface RefundPanelProps {
  readonly live: LiveCampaign;
  readonly protocol: CampaignProtocol;
  readonly referenceScriptHint?: ReferenceScriptLocation;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly nowMs: number;
  readonly onOpenWalletDialog: () => void;
  readonly onCampaignUpdated: (receipt: TxReceipt) => void;
}

export function RefundPanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  nowMs,
  onOpenWalletDialog,
  onCampaignUpdated,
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

  const [earlyOpen, setEarlyOpen] = useState(false);
  const [selectedApprovers, setSelectedApprovers] = useState<string[]>(() => {
    const normalized = terms.approvers.map((h) => h.toLowerCase());
    const chosen: string[] = [];
    if (myKeyHash && normalized.includes(myKeyHash)) chosen.push(myKeyHash);
    for (const h of normalized) {
      if (chosen.length >= terms.quorum) break;
      if (!chosen.includes(h)) chosen.push(h);
    }
    return chosen;
  });

  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });
  const [shareBundle, setShareBundle] = useState<CosignShareBundle | null>(null);

  if (overview.stage.kind === "completed") return null;

  const isBusy =
    txState.phase === "building" ||
    txState.phase === "awaiting-signature" ||
    txState.phase === "submitting" ||
    txState.phase === "confirming";
  const submissionPending = txState.phase === "submitted" || txState.phase === "submission-uncertain";

  const approverCountValid = selectedApprovers.length === terms.quorum;
  const canSubmitEarlyDirectly =
    terms.quorum === 1 && selectedApprovers[0] !== undefined && myKeyHashes.has(selectedApprovers[0]);

  const toggleApprover = (hash: string) => {
    const lower = hash.toLowerCase();
    setSelectedApprovers((prev) => {
      if (prev.includes(lower)) return prev.filter((item) => item !== lower);
      if (prev.length >= terms.quorum) return [...prev.slice(1), lower];
      return [...prev, lower];
    });
  };

  const columns: readonly TableColumn<RefundPayoutRow>[] = [
    {
      key: "output",
      header: "Output",
      render: (row) => `Output ${row.outputIndex}`,
    },
    {
      key: "role",
      header: "Recipient role",
      render: (row) => row.role,
    },
    {
      key: "address",
      header: "Address",
      render: (row) => (
        <span className="mono" title={row.address}>
          {shortenAddress(row.address, 12, 8)}
        </span>
      ),
    },
    {
      key: "units",
      header: "Units",
      numeric: true,
      render: (row) => (row.units !== null ? row.units.toLocaleString("en-US") : "Reserve"),
    },
    {
      key: "amount",
      header: `Payout (${unit})`,
      numeric: true,
      render: (row) => formatAda(row.lovelace, { unit }),
    },
  ];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || submissionPending) return;
    if (!isDue && !approverCountValid) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    const contributorCount = live.campaign.positions.length;
    const summary = {
      what: `Refund of ${formatAda(refundPreview.totalContributorRefundLovelace, { unit })}`,
      to: contributorCount === 1 ? "1 contributor" : `${contributorCount} contributors`,
    };
    if (session.isWrongNetwork) {
      setTxState({ phase: "failed", error: mapChainError(new Error("NETWORK_MISMATCH")), summary });
      return;
    }
    if (session.isPureCosigner) {
      setTxState({
        phase: "failed",
        error: mapChainError(
          new Error("INSUFFICIENT_FUNDS: submitting a refund requires tADA for the network fee and collateral."),
        ),
        summary,
      });
      return;
    }

    setShareBundle(null);
    setTxState({
      phase: "building",
      label: isDue
        ? "Building permissionless due refund transaction..."
        : "Building early approver refund transaction...",
      summary,
    });

    try {
      const { provider, offchain, network } = await loadCampaignChain(providerPlan, session);

      const built = await offchain.buildRefundTx({
        provider,
        network,
        protocol,
        payer: session.api,
        live,
        approvers: isDue ? undefined : selectedApprovers,
        referenceScriptHint,
      });

      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });

      if (isDue || canSubmitEarlyDirectly) {
        setTxState({
          phase: "awaiting-signature",
          label: `Approve the closing refund transaction in ${session.walletName}.`,
          summary,
        });
        await built.built.sign({ signers: [session.api], partial: false });

        const receipt = await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: setTxState });
        setTxState(receipt);
        if (receipt.phase === "confirmed") onCampaignUpdated(receipt);
        return;
      }

      setTxState({
        phase: "awaiting-signature",
        label: `Partially sign early refund in ${session.walletName} (covers fee, collateral, and your approver signature if selected).`,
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
        actionLabel: "Early refund",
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

  if (!isDue && !earlyOpen) {
    return (
      <Card
        title="Early refund (approvers)"
        subtitle={`Available before the deadline if ${terms.quorum} of ${terms.approvers.length} approvers agree`}
        action={
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={false}
            onClick={() => setEarlyOpen(true)}
          >
            Prepare early refund
          </Button>
        }
      >
        <p className="outcome-summary">
          Public refunds become permissionless after{" "}
          {overview.stage.nextDeadlineMs !== null
            ? formatUtcDateTime(overview.stage.nextDeadlineMs)
            : "the deadline"}
          . Before that time, a quorum of {terms.quorum} approvers can close the campaign early and
          return every contributor&apos;s unspent {unit} with zero protocol fee.
        </p>
      </Card>
    );
  }

  return (
    <Card
      title={isDue ? "Trigger due refund (anyone)" : "Early refund by approvers"}
      subtitle={
        isDue
          ? "Deadline passed. Any wallet can submit this closing transaction."
          : `Requires ${terms.quorum} of ${terms.approvers.length} approvers to close before the deadline`
      }
      action={
        !isDue ? (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={true}
            onClick={() => setEarlyOpen(false)}
          >
            Collapse
          </Button>
        ) : undefined
      }
    >
      <form className="stack-md" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {isDue ? (
          <Notice tone="warning" title="Permissionless closing refund">
            Anyone can submit this transaction. The caller pays only the Cardano network fee and
            supplies collateral. Protocol fee on refunds is always 0 {unit}. Every contributor
            receives their exact unspent share and the sponsor recovers the reserve in one atomic
            transaction.
          </Notice>
        ) : (
          <fieldset className="fieldset-plain stack-sm">
            <legend className="sr-only">
              Select exact {terms.quorum} approvers for early refund
            </legend>
            <div className="field__meta-row">
              <span className="field__label" aria-hidden="true">
                Select exact {terms.quorum} approvers for early refund
              </span>
              <span className="field__counter">
                {selectedApprovers.length} / {terms.quorum} selected
              </span>
            </div>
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
        )}

        <div className="stack-sm">
          <p className="card__title">Before you sign (exact closing payouts)</p>
          <Table
            ariaLabel="Refund payout schedule"
            columns={columns}
            rows={refundPreview.rows}
            getRowKey={(row) => `out-${row.outputIndex}`}
            caption={`Total contributor refunds: ${formatAda(refundPreview.totalContributorRefundLovelace, { unit })}. Sponsor reserve returned: ${formatAda(refundPreview.sponsorReserveLovelace, { unit })}. Protocol fee: 0 ${unit}.`}
          />
        </div>

        <div className="row-actions">
          {wallet.session ? (
            <Button
              type="submit"
              variant={isDue ? "primary" : "danger"}
              loading={isBusy}
              disabled={(!isDue && !approverCountValid) || submissionPending || wallet.session.isWrongNetwork}
            >
              {isBusy
                ? "Building..."
                : isDue
                  ? "Sign and submit due refund"
                  : canSubmitEarlyDirectly
                    ? "Sign and submit early refund"
                    : "Build and partially sign early refund"}
            </Button>
          ) : (
            <Button type="button" variant="primary" onClick={onOpenWalletDialog}>
              Connect wallet to {isDue ? "submit refund" : "build early refund"}
            </Button>
          )}
        </div>

        <TxStatus state={txState} plan={providerPlan} />

        {shareBundle ? <CosignShareCard bundle={shareBundle} network={providerPlan.network} /> : null}
      </form>
    </Card>
  );
}
