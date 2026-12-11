import { useState, type FormEvent } from "react";
import type { CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { adaUnitForNetwork, formatAda, formatUtcDateTime } from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import { Button, Card, Field, Notice, TxStatus, type TxLifecycleState, type TxReceipt } from "../../ui";
import { verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import { computeContributionBounds, computeContributionPreview } from "./campaignViewModel";

export interface ContributePanelProps {
  readonly live: LiveCampaign;
  readonly protocol: CampaignProtocol;
  readonly referenceScriptHint?: ReferenceScriptLocation;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  readonly onCampaignUpdated: (receipt: TxReceipt) => void;
}

export function ContributePanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  onOpenWalletDialog,
  onCampaignUpdated,
}: ContributePanelProps) {
  const unit = adaUnitForNetwork(providerPlan.network);
  const bounds = computeContributionBounds(live.campaign, wallet.session?.address);
  const [unitsRaw, setUnitsRaw] = useState(() => (bounds ? String(bounds.min) : "1"));
  const [touched, setTouched] = useState(false);
  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });

  if (bounds === null) return null;

  const parsedUnits = /^\d+$/.test(unitsRaw.trim()) ? Number.parseInt(unitsRaw.trim(), 10) : Number.NaN;
  const check = computeContributionPreview(live.campaign, parsedUnits, wallet.session?.address);
  const isBusy =
    txState.phase === "building" ||
    txState.phase === "awaiting-signature" ||
    txState.phase === "submitting" ||
    txState.phase === "confirming";
  const submissionPending = txState.phase === "submitted" || txState.phase === "submission-uncertain";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (isBusy || submissionPending || !check.ok) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    if (session.isWrongNetwork) {
      setTxState({
        phase: "failed",
        error: mapChainError(new Error("NETWORK_MISMATCH")),
      });
      return;
    }
    if (session.isPureCosigner) {
      setTxState({
        phase: "failed",
        error: mapChainError(new Error("INSUFFICIENT_FUNDS: wallet has no ADA UTxOs.")),
      });
      return;
    }

    setTxState({
      phase: "building",
      label: "Building contribution transaction and reading latest chain slot...",
    });

    try {
      const { provider, offchain, network } = await loadCampaignChain(providerPlan, session);

      const built = await offchain.buildContributeTx({
        provider,
        network,
        protocol,
        payer: session.api,
        live,
        units: check.preview.units,
        refundTo: session.address,
        referenceScriptHint,
      });

      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });

      setTxState({
        phase: "awaiting-signature",
        label: `Approve the ${formatAda(check.preview.totalCostLovelace, { unit })} contribution in ${session.walletName}.`,
      });
      await built.built.sign({ signers: [session.api], partial: false });

      const receipt = await submitCampaignTx({ tx: built, provider, wallet: session, onProgress: setTxState });
      setTxState(receipt);
      if (receipt.phase === "confirmed") onCampaignUpdated(receipt);
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err) });
    }
  };

  return (
    <Card
      title="Contribute units"
      subtitle={`Funding open until ${formatUtcDateTime(live.campaign.terms.fundingDeadline)}`}
    >
      <form className="stack-md" onSubmit={(e) => void handleSubmit(e)} noValidate>
        {bounds.mustBuyAllRemaining ? (
          <Notice tone="info" title="Final remainder contribution">
            Only {bounds.remainingUnits} units remain (below the {live.campaign.terms.minimum}-unit
            minimum), so this contribution must purchase all {bounds.remainingUnits} remaining
            units.
          </Notice>
        ) : null}

        <Field
          label={`Units to buy (${bounds.min} to ${bounds.max})`}
          type="number"
          inputMode="numeric"
          min={bounds.min}
          max={bounds.max}
          step={1}
          value={unitsRaw}
          onChange={(e) => setUnitsRaw(e.target.value)}
          onBlur={() => setTouched(true)}
          error={touched && !check.ok ? check.error : undefined}
          hint={
            bounds.existingUnits > 0
              ? `You already hold ${bounds.existingUnits} units; new units add to your existing position.`
              : `Minimum contribution is ${bounds.min} units. ${bounds.remainingUnits} units left.`
          }
        />

        {check.ok ? (
          <div className="preview-box" aria-label="Contribution preview">
            <p className="card__title">Before you sign</p>
            <dl className="kv-list">
              <dt>Price per unit</dt>
              <dd className="tabular">{formatAda(check.preview.pricePerUnitLovelace, { unit })}</dd>
              <dt>Deposit to campaign</dt>
              <dd className="tabular">{formatAda(check.preview.totalCostLovelace, { unit })}</dd>
              <dt>Your resulting position</dt>
              <dd className="tabular">
                {check.preview.nextPositionUnits} units
                {check.preview.fillsGoal ? " (completes funding goal)" : ""}
              </dd>
              <dt>Refund if funding fails</dt>
              <dd className="tabular">
                {formatAda(check.preview.recoverableIfRefundedLovelace, { unit })} (0% protocol fee)
              </dd>
              <dt>Funding deadline</dt>
              <dd className="tabular">{formatUtcDateTime(live.campaign.terms.fundingDeadline)}</dd>
            </dl>
          </div>
        ) : null}

        <div className="row-actions">
          {wallet.session ? (
            <Button
              type="submit"
              variant="primary"
              loading={isBusy}
              disabled={!check.ok || submissionPending || wallet.session.isWrongNetwork}
            >
              {isBusy
                ? "Processing..."
                : check.ok
                  ? `Contribute ${formatAda(check.preview.totalCostLovelace, { unit })}`
                  : "Contribute"}
            </Button>
          ) : (
            <Button type="button" variant="primary" onClick={onOpenWalletDialog}>
              Connect wallet to contribute
            </Button>
          )}
        </div>

        <TxStatus
          state={txState}
          plan={providerPlan}
          summary={
            check.ok
              ? {
                  what: `Contribution of ${formatAda(check.preview.totalCostLovelace, { unit })}`,
                  to: "this campaign's contract",
                }
              : undefined
          }
        />
      </form>
    </Card>
  );
}
