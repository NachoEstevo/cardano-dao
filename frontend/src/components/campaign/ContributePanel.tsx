import { useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { CampaignProtocol, LiveCampaign, ReferenceScriptLocation } from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { adaUnitForNetwork, formatAda } from "../../chain/format";
import { loadCampaignChain, submitCampaignTx } from "../../chain/protocol";
import { Button, Icon } from "../../ui";
import { verifyWalletIdentityBeforeSign } from "../../wallet/cip30";
import { mapChainError } from "../../wallet/errors";
import type { UseWalletResult } from "../../wallet/useWallet";
import { BackingTerms } from "./BackingTerms";
import { walletIdentity } from "./campaignRoles";
import {
  computeContributionBounds,
  computeContributionPreview,
  refundScenarios,
} from "./campaignViewModel";
import { AddressText, Receipt, ReceiptRow } from "./Receipt";
import type { CampaignTx } from "./useCampaignTx";

export interface ContributePanelProps {
  readonly live: LiveCampaign;
  readonly protocol: CampaignProtocol;
  readonly referenceScriptHint?: ReferenceScriptLocation;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  /** Units as typed. The page owns them to draw the floors that they add. */
  readonly unitsText: string;
  readonly onUnitsTextChange: (text: string) => void;
  readonly onOpenWalletDialog: () => void;
  readonly tx: CampaignTx;
  /** Status of the transaction, shown under the button that sends it. */
  readonly children?: ReactNode;
}

/** Whole number of units in a text field, or NaN. */
export function parseUnits(text: string): number {
  return /^\d+$/.test(text.trim()) ? Number.parseInt(text.trim(), 10) : Number.NaN;
}

export function ContributePanel({
  live,
  protocol,
  referenceScriptHint,
  providerPlan,
  wallet,
  unitsText,
  onUnitsTextChange,
  onOpenWalletDialog,
  tx,
  children,
}: ContributePanelProps) {
  const unit = adaUnitForNetwork(providerPlan.network);
  const bounds = computeContributionBounds(live.campaign, wallet.session?.address);
  const [touched, setTouched] = useState(false);

  if (bounds === null) return null;

  const units = parseUnits(unitsText);
  const check = computeContributionPreview(live.campaign, units, wallet.session?.address);
  const balance =
    wallet.session && !wallet.session.balanceReadError ? wallet.session.balanceLovelace : null;
  const tooLittle = check.ok && balance !== null && balance < check.preview.totalCostLovelace;
  const inRange = Math.min(bounds.max, Math.max(bounds.min, Number.isNaN(units) ? bounds.min : units));
  const fill =
    bounds.max > bounds.min ? ((inRange - bounds.min) / (bounds.max - bounds.min)) * 100 : 100;
  const setUnits = (next: number) =>
    onUnitsTextChange(String(Math.min(bounds.max, Math.max(bounds.min, next))));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (tx.locked || !check.ok) return;

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    const amount = formatAda(check.preview.totalCostLovelace, { unit });
    const summary = { what: `Contribution of ${amount}`, to: "this campaign's contract" };
    if (session.isWrongNetwork) {
      tx.report({
        phase: "failed",
        error: mapChainError(new Error("NETWORK_MISMATCH")),
        summary,
      });
      return;
    }
    if (session.isPureCosigner) {
      tx.report({
        phase: "failed",
        error: mapChainError(new Error("INSUFFICIENT_FUNDS: wallet has no ADA UTxOs.")),
        summary,
      });
      return;
    }

    tx.report({
      phase: "building",
      label: "Reading the latest state of the campaign.",
      summary,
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

      tx.report({
        phase: "awaiting-signature",
        label: `Approve ${amount} plus a network fee of ${formatAda(built.summary.fee, { unit })} in ${session.walletName}.`,
        summary,
      });
      await built.built.sign({ signers: [session.api], partial: false });

      tx.report(await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: tx.report }));
    } catch (err) {
      tx.report({ phase: "failed", error: mapChainError(err), summary });
    }
  };

  return (
    <form className="action" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <div className="units">
        <div className="units__row">
          <div className="units__field">
            <button
              type="button"
              className="units__step"
              aria-label="One unit less"
              disabled={tx.locked || inRange <= bounds.min}
              onClick={() => setUnits(inRange - 1)}
            >
              <Icon icon="minus" size={20} />
            </button>
            <label className="sr-only" htmlFor="contribute-units">
              Units to buy
            </label>
            <input
              id="contribute-units"
              className="units__input"
              type="number"
              inputMode="numeric"
              min={bounds.min}
              max={bounds.max}
              step={1}
              value={unitsText}
              disabled={tx.locked}
              style={{ "--chars": Math.max(2, unitsText.length) } as CSSProperties}
              onChange={(e) => onUnitsTextChange(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={touched && !check.ok ? true : undefined}
              aria-describedby={
                touched && !check.ok
                  ? "contribute-units-error contribute-units-hint"
                  : "contribute-units-hint"
              }
            />
            <button
              type="button"
              className="units__step"
              aria-label="One unit more"
              disabled={tx.locked || inRange >= bounds.max}
              onClick={() => setUnits(inRange + 1)}
            >
              <Icon icon="plus" size={20} />
            </button>
            <span aria-hidden="true">{units === 1 ? "unit" : "units"}</span>
          </div>
          <p id="contribute-units-hint" className="field__hint">
            {bounds.mustBuyAllRemaining
              ? `Only ${bounds.max} left, all together`
              : `${bounds.min.toLocaleString("en-US")} at least, ${bounds.max.toLocaleString("en-US")} left`}
          </p>
        </div>

        {bounds.max > bounds.min ? (
          <input
            className="slider"
            type="range"
            aria-label="Units to buy"
            min={bounds.min}
            max={bounds.max}
            step={1}
            value={inRange}
            disabled={tx.locked}
            style={{ "--fill": `${fill}%` } as CSSProperties}
            onChange={(e) => onUnitsTextChange(e.target.value)}
          />
        ) : null}

        {touched && !check.ok ? (
          <p id="contribute-units-error" className="field__error" role="alert">
            {check.error}
          </p>
        ) : null}
      </div>

      {check.ok && (
        <BackingTerms
          campaign={live.campaign}
          preview={check.preview}
          identity={walletIdentity(wallet.session)}
          unit={unit}
        />
      )}

      {check.ok ? (
        <Receipt label="Before you sign">
          <ReceiptRow label="To the contract">
            <AddressText address={protocol.address} />
          </ReceiptRow>
          {refundScenarios(live.campaign, check.preview.units).map(({ missed, lovelace }) => (
            <ReceiptRow key={missed} label={`Back if ${missed}`}>
              {formatAda(lovelace, { unit })}
            </ReceiptRow>
          ))}
        </Receipt>
      ) : null}

      {tooLittle ? (
        <p className="field__error" role="status">
          Your wallet holds {formatAda(balance, { unit })}.
        </p>
      ) : null}

      <div className="action__go">
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="btn--block"
          loading={tx.busyLabel !== null}
          disabled={!check.ok || tx.locked || wallet.session?.isWrongNetwork === true}
        >
          {tx.busyLabel ??
            (check.ok
              ? `Contribute ${formatAda(check.preview.totalCostLovelace, { unit })}`
              : "Contribute")}
        </Button>
      </div>

      {children}
    </form>
  );
}
