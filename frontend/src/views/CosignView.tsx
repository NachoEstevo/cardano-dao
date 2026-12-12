import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { CampaignProtocol, CosignWallet, StrictCosignReview } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatSpan,
  formatUtcDateTime,
  sanitizeOnChainText,
  shortenHash,
} from "../chain/format";
import type { ResolvedProtocolState, SessionProtocolOverride } from "../chain/protocol";
import { createMeshProvider } from "../chain/provider";
import { useNow } from "../chain/useNow";
import { Avatar } from "../components/Avatar";
import { CampaignPicture } from "../components/campaign/CampaignPicture";
import { walletIdentity } from "../components/campaign/campaignRoles";
import { computeMilestoneSchedule, resolveCosignNetwork } from "../components/campaign/campaignViewModel";
import { Evidence } from "../components/campaign/Evidence";
import { EvidenceReview, useEvidenceReview } from "../components/campaign/EvidenceReview";
import { AddressText, Receipt, ReceiptRow } from "../components/campaign/Receipt";
import { ContractsNotice } from "../components/ChainState";
import { parseCosignInput, readCosignWallet } from "../components/cosign/cosignHelpers";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { campaignTower, type TowerSpec } from "../components/tower/towerModel";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import { Button, CopyButton, Icon, Notice, txBusyLabel, TxStatus, type TxLifecycleState, type TxSummary } from "../ui";
import { signPartialTx, verifyWalletIdentityBeforeSign, type ConnectedWalletSession } from "../wallet/cip30";
import { mapChainError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";

export interface CosignViewProps {
  readonly initialFragment: string | null;
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly protocolOverride: SessionProtocolOverride | null;
  readonly onApplyProtocolOverride: (override: SessionProtocolOverride | null) => void;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
}

function snapshot(wallet: CosignWallet) {
  return JSON.stringify([[...wallet.paymentKeys].sort(), wallet.inputs.map(i => i.txHash + "#" + i.outputIndex).sort()]);
}

async function reviewErrorMessage(error: unknown) {
  const fallback = mapChainError(error).message;
  try {
    const lib = await loadOffChainLibrary();
    return error instanceof lib.CosignReviewError ? error.message : fallback;
  } catch {
    return fallback;
  }
}

async function reviewTransaction(cbor: string, protocol: CampaignProtocol, plan: ProviderPlan, session: ConnectedWalletSession | null) {
  const [lib, mesh, provider] = await Promise.all([loadOffChainLibrary(), loadMeshCore(), createMeshProvider(plan)]);
  const networkName = resolveCosignNetwork(plan.network, plan.kind === "devnet");
  const network = await lib.resolveCampaignNetwork(networkName, provider);
  const identity = session && {
    expectedNetwork: plan.network, expectedChangeAddressHex: session.rawChangeAddressHex,
    expectedNetworkMagic: mesh.networkConfig(network).magic, providerPlan: plan, allowEmptyWallet: true,
  };
  if (session && identity) await verifyWalletIdentityBeforeSign(session.api, identity);
  const inventory = session ? await readCosignWallet(session) : null;
  const { review, campaign } = await lib.inspectLiveCosignTx(cbor, { network, provider, protocol, wallet: inventory });
  const envelope = lib.encodeCosignEnvelope({ v: 1, network: networkName, cbor: review.cbor });
  let fragment: string | null = null;
  try { fragment = lib.encodeCosignFragment(review.cbor); } catch { /* Large transactions travel as JSON. */ }
  return { review, campaign, provider, identity, inventory, envelope, fragment };
}

/** What the signers are agreeing to, in the words of the person who gets the money. */
function summarize(review: StrictCosignReview, unit: "ADA" | "tADA") {
  const to = review.payouts.filter(({ role }) => role === (review.action === "pay" ? "developer" : "refund"));
  const amount = formatAda(to.reduce((sum, { lovelace }) => sum + lovelace, 0n), { unit });
  const whom = review.action === "pay" ? "the developer" : to.length === 1 ? "1 contributor" : `${to.length} contributors`;
  const summary: TxSummary = { what: review.action === "pay" ? `Payment of ${amount}` : `Refund of ${amount}`, to: whom };
  return { amount, whom, summary };
}

export function CosignDetails({ review, brief, unit, myKeys = [], delivery, busy = false }: {
  readonly review: StrictCosignReview;
  readonly brief: string;
  readonly unit: "ADA" | "tADA";
  readonly myKeys?: readonly string[];
  readonly delivery?: ReturnType<typeof useEvidenceReview>;
  readonly busy?: boolean;
}) {
  const amount = (lovelace: bigint) => formatAda(lovelace, { unit });
  const labels = { developer: "Developer", protocol: "Protocol fee", sponsor: "Sponsor reserve", refund: "Contributor refund" };
  const paid = (role: keyof typeof labels) =>
    review.payouts.filter((payout) => payout.role === role).reduce((sum, { lovelace }) => sum + lovelace, 0n);
  const developer = review.payouts.find(({ role }) => role === "developer");
  const reserve = paid("sponsor");
  const approvals = review.approvers.filter(key => review.signed.includes(key)).length;

  return (
    <>
      {review.action === "pay" ? (
        <div className="stack-xs">
          <h2 className="section-title">Campaign brief</h2>
          <p className="story__brief"><bdi>{sanitizeOnChainText(brief)}</bdi></p>
          <h2 className="section-title">Evidence for milestone {review.milestone}</h2>
          {review.evidence?.text && sanitizeOnChainText(review.evidence.text).trim() ? (
            <Evidence text={review.evidence.text} />
          ) : (
            <p>The evidence has no readable text. Check the exact bytes below before signing.</p>
          )}
          {delivery ? <EvidenceReview review={delivery} disabled={busy} cosigner /> : null}
        </div>
      ) : null}

      <h2 className="section-title">{approvals} of {review.approvers.length} required approvals</h2>
      <ul className="people" aria-label="Approvers">
        {review.approvers.map((key) => {
          const signed = review.signed.includes(key);
          return (
            <li key={key} className="people__row">
              <Avatar seed={key} size={40} />
              {myKeys.includes(key.toLowerCase()) ? (
                <strong title={key}>You</strong>
              ) : (
                <span className="mono" title={key}>
                  {shortenHash(key, 6, 6)}
                </span>
              )}
              <span className={signed ? "people__value badge badge--success" : "people__value badge"}>
                <Icon icon={signed ? "check" : "clock"} size={16} />
                {signed ? "Signed" : "Waiting"}
              </span>
            </li>
          );
        })}
      </ul>

      <Receipt label="Before you sign">
        {developer ? (
          <ReceiptRow label="Developer">
            <AddressText address={developer.address} />
          </ReceiptRow>
        ) : null}
        {review.action === "pay" ? <ReceiptRow label="Protocol fee">{amount(paid("protocol"))}</ReceiptRow> : null}
        {reserve > 0n ? <ReceiptRow label="Reserve back to the sponsor">{amount(reserve)}</ReceiptRow> : null}
        {review.locked > 0n ? <ReceiptRow label="Stays in the campaign">{amount(review.locked)}</ReceiptRow> : null}
        <ReceiptRow label="Network fee paid by the initiator">{amount(review.networkFee)}</ReceiptRow>
      </Receipt>

      <details className="more">
        <summary>Everything it does</summary>
        <dl className="kv-list more__body">
          <dt>Campaign token</dt>
          <dd className="mono">{review.unit}</dd>
          <dt>Transaction ID</dt>
          <dd className="mono">{review.txHash}</dd>
          {review.evidence ? (
            <>
              <dt>Exact evidence bytes</dt>
              <dd className="mono">{review.evidence.hex}</dd>
            </>
          ) : null}
          {review.payouts.map((payout, index) => (
            <Fragment key={index}>
              <dt>{labels[payout.role]}</dt>
              <dd>
                {amount(payout.lovelace)} to <span className="mono">{payout.address}</span>
              </dd>
            </Fragment>
          ))}
          <dt>Still locked in the campaign</dt>
          <dd>{amount(review.locked)}</dd>
          <dt>Fee payer</dt>
          <dd className="mono">{review.payer}</dd>
          <dt>Network fee</dt>
          <dd>{amount(review.networkFee)}</dd>
          <dt>Maximum collateral loss for the payer</dt>
          <dd>{amount(review.collateralAtRisk)}</dd>
          <dt>Expires</dt>
          <dd>{formatUtcDateTime(review.validUntil)}</dd>
          <dt>Approver keys</dt>
          <dd className="mono">{review.approvers.join(", ")}</dd>
        </dl>
      </details>
    </>
  );
}

/** Stands in for the campaign until there is a transaction to show. */
const SAMPLE: TowerSpec = { seed: "hazel", shares: [4, 3, 3], funded: 1, paid: 1 };

export function CosignView({ initialFragment, providerPlan, protocolState, protocolOverride, onApplyProtocolOverride,
  runtimeProviderKey, onApplyProviderKey, wallet, onOpenWalletDialog }: CosignViewProps) {
  const unit = adaUnitForNetwork(providerPlan.network);
  const network = resolveCosignNetwork(providerPlan.network, providerPlan.kind === "devnet");
  const protocol = protocolState.status === "ready" ? protocolState.protocol : null;
  const session = wallet.session;
  const [input, setInput] = useState(initialFragment ?? "");
  const [reviewed, setReviewed] = useState<Awaited<ReturnType<typeof reviewTransaction>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<TxLifecycleState>({ phase: "idle" });
  const now = useNow();
  const [submission, setSubmission] = useState<"unacknowledged" | "submitted" | null>(null);
  const generation = useRef(0);
  const reset = useCallback(() => {
    generation.current++;
    setReviewed(null);
    setError(null);
    setSubmission(null);
    setState({ phase: "idle" });
  }, []);

  const inspect = useCallback(async (text: string) => {
    reset();
    const ticket = generation.current;
    if (!protocol) return;
    setState({ phase: "building", label: "Comparing it with the campaign on chain." });
    try {
      const parsed = await parseCosignInput(text);
      if (!parsed.ok) throw new Error(parsed.error);
      if (parsed.envelopeNetwork && parsed.envelopeNetwork !== network) throw new Error("The envelope belongs to a different network.");
      const checked = await reviewTransaction(parsed.cbor, protocol, providerPlan, session);
      if (ticket !== generation.current) return;
      setReviewed(checked); setState({ phase: "idle" });
    } catch (e) {
      if (ticket !== generation.current) return;
      const message = await reviewErrorMessage(e);
      if (ticket !== generation.current) return;
      setError(message); setState({ phase: "idle" });
    }
  }, [reset, protocol, network, providerPlan, session]);

  useEffect(() => {
    reset();
    if (initialFragment) { setInput(initialFragment); void inspect(initialFragment); }
    return () => { generation.current++; };
  }, [initialFragment, inspect, reset]);

  const busyLabel = txBusyLabel(state);
  const busy = busyLabel !== null;
  const review = reviewed?.review;
  const mySignature = session && review?.signer && review.missing.includes(review.signer);
  const delivery = useEvidenceReview(
    mySignature && review?.action === "pay" ? review.evidence?.text ?? "" : "",
    `${review?.txHash}:${review?.signer}`,
  );
  const act = async (action: "sign" | "submit") => {
    if (!protocol || !reviewed || !review || busy) return;
    if (action === "sign" && !delivery.ready) return;
    const ticket = ++generation.current;
    let attempted: string | null = null;
    let submitted: string | null = null;
    const { summary } = summarize(review, unit);
    const current = () => { if (ticket !== generation.current) throw new Error("The open transaction changed."); };
    try {
      setError(null);
      setState({ phase: "building", label: "Comparing it with the campaign on chain again.", summary });
      const fresh = await reviewTransaction(review.cbor, protocol, providerPlan, session);
      current();
      if (fresh.review.cbor !== review.cbor || fresh.review.signer !== review.signer) throw new Error("The transaction or wallet changed. Inspect it again.");
      if (action === "sign") {
        if (!session || !fresh.identity || !fresh.inventory) throw new Error("Connect your approver wallet.");
        await verifyWalletIdentityBeforeSign(session.api, fresh.identity);
        if (snapshot(await readCosignWallet(session)) !== snapshot(fresh.inventory)) throw new Error("The wallet inventory changed. Inspect it again.");
        current();
        setState({ phase: "awaiting-signature", label: "Approve it in your wallet.", summary });
        const signed = await fresh.review.signWith(bytes => signPartialTx(session.api, bytes));
        current();
        const next = await reviewTransaction(signed.cbor, protocol, providerPlan, session);
        current();
        setReviewed(next);
        setState({ phase: "signed", txHash: review.txHash, feeLovelace: review.networkFee, summary,
          note: signed.missing.length ? "Send this updated transaction to the next approver." : "All required approvals are in. Send the transaction to Cardano." });
      } else {
        const lib = await loadOffChainLibrary();
        current();
        setState({ phase: "submitting", txHash: review.txHash, summary });
        const txHash = await lib.submitReviewedCosign(fresh.review, {
          submitTx: bytes => {
            current();
            attempted = fresh.review.txHash;
            setSubmission("unacknowledged");
            return fresh.provider.submitTx(bytes);
          },
        });
        submitted = txHash;
        current();
        setSubmission("submitted");
        setState({ phase: "confirming", txHash: review.txHash, summary });
        await lib.confirmCampaignTransaction(txHash, fresh.provider);
        current();
        setState({ phase: "confirmed", txHash: review.txHash, feeLovelace: review.networkFee, summary });
      }
    } catch (e) {
      if (ticket !== generation.current) return;
      const detail = e instanceof Error && "code" in e && e.code === "SCRIPT_FAILED"
        ? "Script execution failed on chain. The collateral was charged." : await reviewErrorMessage(e);
      if (ticket !== generation.current) return;
      if (submitted) setError(`Submitted ${submitted}. ${detail}`);
      else if (attempted) setError(`The provider did not acknowledge the submission. Check transaction ID ${attempted} on chain before trying again.`);
      else setError(detail);
      setReviewed(null); setState({ phase: "idle" });
    }
  };

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    reset();
    if (file.size > 33500) {
      setError("The transaction file is too large.");
      return;
    }
    const ticket = generation.current;
    const text = await file.text();
    if (ticket === generation.current) {
      setInput(text);
      void inspect(text);
    }
  };

  const confirmed = state.phase === "confirmed";
  const live = reviewed?.campaign;
  let spec = live ? campaignTower(live.id, live.campaign, { due: confirmed && review?.action === "early-refund" }) : SAMPLE;
  if (confirmed && review?.action === "pay") spec = { ...spec, paid: spec.paid + 1 };
  const link = reviewed?.fragment ? location.origin + location.pathname + reviewed.fragment : null;

  return (
    <section className="container campaign" aria-labelledby="cosign-title">
      <CampaignPicture
        spec={spec}
        milestones={live && !confirmed ? computeMilestoneSchedule(live.campaign, now) : []}
        unit={unit}
        nowMs={now}
      />

      <div className="campaign__side">
        {review && reviewed ? (
          <>
            <header className="stack-xs">
              <p className="campaign__stage">
                {review.action === "pay" ? `Payment for milestone ${review.milestone}` : "Early refund"}
              </p>
              <h1 id="cosign-title" className="campaign__title">
                <bdi>{sanitizeOnChainText(reviewed.campaign.campaign.terms.title)}</bdi>
              </h1>
            </header>

            <dl className="facts">
              <div>
                <dt>to {summarize(review, unit).whom}</dt>
                <dd className="figure">{summarize(review, unit).amount}</dd>
              </div>
              {!confirmed && review.validUntil > now ? (
                <div>
                  <dt>left to sign</dt>
                  <dd className="figure">{formatSpan(review.validUntil - now)}</dd>
                </div>
              ) : null}
            </dl>

            <CosignDetails review={review} brief={reviewed.campaign.campaign.terms.brief} unit={unit}
              myKeys={walletIdentity(session)?.keyHashes} delivery={delivery} busy={busy} />

            <div className="stack-sm">
              {confirmed ? null : review.missing.length === 0 ? (
                <Button variant="primary" size="lg" loading={busy} onClick={() => void act("submit")}>
                  {busyLabel ?? "Send it"}
                </Button>
              ) : !session ? (
                <Button variant="primary" size="lg" onClick={onOpenWalletDialog}>
                  Connect wallet
                </Button>
              ) : mySignature ? (
                <Button variant="primary" size="lg" loading={busy} disabled={!delivery.ready} onClick={() => void act("sign")}>
                  {busyLabel ?? "Sign as approver"}
                </Button>
              ) : (
                <p>This wallet has no signature to add. Share the latest copy with the next approver.</p>
              )}

              {!confirmed && review.missing.length > 0 && !busy ? (
                <div className="row-actions">
                  <CopyButton value={link ?? reviewed.envelope} icon="link" label={link ? "Copy link for approvers" : "Copy as text"} />
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <header className="stack-xs">
              <h1 id="cosign-title" className="campaign__title">
                Sign a payment
              </h1>
              <p className="lede">Paste the link you were sent.</p>
            </header>
            <div className="stack-md">
              <label className="sr-only" htmlFor="cosign-input">
                Link, file or text of the transaction
              </label>
              <textarea
                id="cosign-input"
                className="field__input field__textarea mono"
                rows={4}
                value={input}
                spellCheck={false}
                onChange={(e) => {
                  reset();
                  setInput(e.target.value);
                }}
              />
              <Button
                variant="primary"
                size="lg"
                loading={busy}
                disabled={!protocol || !input.trim()}
                onClick={() => void inspect(input)}
              >
                {busy ? "Checking" : "Open it"}
              </Button>
              <label className="link file-upload-btn">
                Open a file instead
                <input
                  type="file"
                  className="sr-only"
                  accept=".json,application/json"
                  onChange={(e) => void openFile(e.target.files?.[0])}
                />
              </label>
            </div>
          </>
        )}

        {error ? (
          <Notice
            tone="danger"
            title={
              submission === "unacknowledged"
                ? "We could not tell whether it was sent"
                : submission === "submitted"
                  ? "Sent, but something went wrong"
                  : "This cannot be signed"
            }
          >
            {error}
          </Notice>
        ) : null}

        {reviewed ? <TxStatus state={state} plan={providerPlan} /> : null}

        {!protocol && protocolState.status !== "loading" ? (
          <div className="stack-xs">
            <ContractsNotice protocolState={protocolState}>
              Payments can be signed once the contracts are deployed.
            </ContractsNotice>
            <ProtocolConfigPanel
              protocolState={protocolState}
              override={protocolOverride}
              onApplyOverride={onApplyProtocolOverride}
              providerPlan={providerPlan}
              runtimeProviderKey={runtimeProviderKey}
              onApplyProviderKey={onApplyProviderKey}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
