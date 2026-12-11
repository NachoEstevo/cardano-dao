import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { CampaignProtocol, CosignWallet, StrictCosignReview } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import { adaUnitForNetwork, formatAda, formatUtcDateTime, sanitizeOnChainText } from "../chain/format";
import type { ResolvedProtocolState, SessionProtocolOverride } from "../chain/protocol";
import { createMeshProvider } from "../chain/provider";
import { resolveCosignNetwork } from "../components/campaign/campaignViewModel";
import { parseCosignInput, readCosignWallet } from "../components/cosign/cosignHelpers";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { loadMeshCore, loadOffChainLibrary } from "../lib/offchain";
import { Button, Card, Notice, TxStatus, type TxLifecycleState } from "../ui";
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
  return { review, title: campaign.campaign.terms.title, provider, identity, inventory, envelope, fragment };
}

export function CosignDetails({ review, title, unit }: {
  review: StrictCosignReview; title: string; unit: "ADA" | "tADA";
}) {
  const labels = { developer: "Developer", protocol: "Protocol fee", sponsor: "Sponsor reserve", refund: "Contributor refund" };
  return <Card title={review.action === "pay" ? `Pay milestone ${review.milestone}` : "Refund contributors early"}
    subtitle={sanitizeOnChainText(title)}>
    <dl className="kv-list">
      <dt>Campaign token</dt><dd className="mono">{review.unit}</dd>
      <dt>Transaction ID</dt><dd className="mono">{review.txHash}</dd>
      {review.evidence && <><dt>Delivery evidence</dt><dd>
        {review.evidence.text !== null && <bdi>{sanitizeOnChainText(review.evidence.text)}</bdi>}
        <details open={review.evidence.text === null}><summary>Exact evidence bytes</summary><code>{review.evidence.hex}</code></details>
      </dd></>}
      {review.payouts.map((p, index) => <Fragment key={index}>
        <dt>{labels[p.role]}</dt><dd>{formatAda(p.lovelace, { unit })} to <span className="mono">{p.address}</span></dd>
      </Fragment>)}
      {review.action === "pay" && !review.payouts.some(p => p.role === "protocol") && <><dt>Protocol fee</dt><dd>{formatAda(0n, { unit })}</dd></>}
      <dt>Still locked in the campaign</dt><dd>{formatAda(review.locked, { unit })}</dd>
      <dt>Fee payer</dt><dd className="mono">{review.payer}</dd>
      <dt>Network fee</dt><dd>{formatAda(review.networkFee, { unit })}</dd>
      <dt>Maximum collateral loss for the payer</dt><dd>{formatAda(review.collateralAtRisk, { unit })}</dd>
      <dt>Expires (UTC)</dt><dd>{formatUtcDateTime(review.validUntil)}</dd>
    </dl>
    <h3>Approver signatures</h3>
    <ul>{review.approvers.map(key => <li key={key}><span className="mono" style={{ overflowWrap: "anywhere" }}>{key}</span> · {review.signed.includes(key) ? "Signed" : "Missing"}</li>)}</ul>
  </Card>;
}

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
  const [copied, setCopied] = useState<string | null>(null);
  const [submission, setSubmission] = useState<"unacknowledged" | "submitted" | null>(null);
  const generation = useRef(0);
  const reset = useCallback(() => {
    generation.current++;
    setReviewed(null);
    setError(null);
    setCopied(null);
    setSubmission(null);
    setState({ phase: "idle" });
  }, []);

  const inspect = useCallback(async (text: string) => {
    reset();
    const ticket = generation.current;
    if (!protocol) return;
    setState({ phase: "building", label: "Checking the transaction against the current campaign…" });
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

  const busy = state.phase === "building" || state.phase === "awaiting-signature" || state.phase === "submitting" || state.phase === "confirming";
  const review = reviewed?.review;
  const act = async (action: "sign" | "submit") => {
    if (!protocol || !reviewed || !review || busy) return;
    const ticket = ++generation.current;
    let attempted: string | null = null;
    let submitted: string | null = null;
    const current = () => { if (ticket !== generation.current) throw new Error("The open transaction changed."); };
    try {
      setError(null);
      setState({ phase: "building", label: "Refreshing the campaign and wallet checks…" });
      const fresh = await reviewTransaction(review.cbor, protocol, providerPlan, session);
      current();
      if (fresh.review.cbor !== review.cbor || fresh.review.signer !== review.signer) throw new Error("The transaction or wallet changed. Inspect it again.");
      if (action === "sign") {
        if (!session || !fresh.identity || !fresh.inventory) throw new Error("Connect your approver wallet.");
        await verifyWalletIdentityBeforeSign(session.api, fresh.identity);
        if (snapshot(await readCosignWallet(session)) !== snapshot(fresh.inventory)) throw new Error("The wallet inventory changed. Inspect it again.");
        current();
        setState({ phase: "awaiting-signature", label: "Approve the verified payment or refund in your wallet." });
        const signed = await fresh.review.signWith(bytes => signPartialTx(session.api, bytes));
        current();
        const next = await reviewTransaction(signed.cbor, protocol, providerPlan, session);
        current();
        setReviewed(next);
        setState({ phase: "signed", txHash: review.txHash, feeLovelace: review.networkFee,
          note: signed.missing.length ? "Share the updated transaction with the remaining approvers." : "All required signatures are present." });
      } else {
        const lib = await loadOffChainLibrary();
        current();
        setState({ phase: "submitting", txHash: review.txHash });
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
        setState({ phase: "confirming", txHash: review.txHash });
        await lib.confirmCampaignTransaction(txHash, fresh.provider);
        current();
        setState({ phase: "confirmed", txHash: review.txHash, feeLovelace: review.networkFee });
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

  const copy = async (format: "JSON" | "link") => {
    if (!reviewed) return;
    try {
      const value = format === "JSON" ? reviewed.envelope : location.origin + location.pathname + reviewed.fragment;
      await navigator.clipboard.writeText(value); setCopied(format + " copied");
    } catch { setCopied("Could not copy the transaction. Copy the JSON envelope below."); }
  };
  return <section className="section page-section" aria-labelledby="cosign-title"><div className="container stack-lg">
    <header className="page-header"><div className="page-header__copy">
      <a className="page-header__back" href="#/campaigns">Back to live campaigns</a>
      <h1 id="cosign-title" className="page-header__title">Inspect a campaign transaction</h1>
      <p className="page-header__subtitle">Review the delivery, recipients and amounts before adding your approval.</p>
    </div></header>
    {!protocol && <ProtocolConfigPanel protocolState={protocolState} override={protocolOverride} onApplyOverride={onApplyProtocolOverride}
      providerPlan={providerPlan} runtimeProviderKey={runtimeProviderKey} onApplyProviderKey={onApplyProviderKey} />}
    <Card title="Transaction from the fee payer"><div className="stack-md">
      <label className="field__label" htmlFor="cosign-input">JSON envelope, cosign link or transaction hex</label>
      <textarea id="cosign-input" className="field__input field__textarea mono" rows={4} value={input}
        onChange={e => { reset(); setInput(e.target.value); }} />
      <div className="row-actions">
        <Button variant="primary" disabled={!protocol || !input.trim() || busy} onClick={() => void inspect(input)}>Inspect transaction</Button>
        <label className="btn btn--secondary btn--md file-upload-btn">Upload JSON<input type="file" className="sr-only" accept=".json,application/json"
          onChange={async e => { const f = e.target.files?.[0]; if (!f) return; reset(); if (f.size > 33500) { setError("The transaction file is too large."); return; }
            const ticket = generation.current; const text = await f.text(); if (ticket === generation.current) { setInput(text); void inspect(text); } }} /></label>
      </div>
    </div></Card>
    {error && <Notice title={submission === "unacknowledged" ? "Submission outcome unknown" : submission === "submitted" ? "Submitted transaction status" : "Verification blocked"} tone="danger">{error}</Notice>}
    {review && reviewed && <><CosignDetails review={review} title={reviewed.title} unit={unit} />
      <div className="row-actions">
        {!session && <Button onClick={onOpenWalletDialog}>Connect approver wallet</Button>}
        {session && !review.signer && review.missing.length > 0 && <p>Your wallet has no pending approval for this transaction.</p>}
        {session && review.signer && review.missing.includes(review.signer) &&
          <Button variant="primary" disabled={busy} onClick={() => void act("sign")}>Sign as approver</Button>}
        {review.missing.length === 0 && state.phase !== "confirmed" &&
          <Button variant="primary" disabled={busy} onClick={() => void act("submit")}>Submit signed transaction</Button>}
        <Button disabled={busy} onClick={() => void copy("JSON")}>Copy JSON envelope</Button>
        {reviewed.fragment && <Button disabled={busy} onClick={() => void copy("link")}>Copy cosign link</Button>}
      </div>
      <details><summary>JSON envelope</summary><textarea aria-label="Verified JSON envelope" className="field__input field__textarea mono" readOnly
        value={reviewed.envelope} /></details>
      {copied && <p role="status">{copied}</p>}
    </>}
    <TxStatus state={state} plan={providerPlan} />
  </div></section>;
}
