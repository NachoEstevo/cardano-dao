import { useEffect, useRef, useState } from "react";
import type { ClubProtocol, LiveCampaign, LiveClub } from "cardao-build-off-chain";

import {
  clubError, prepareClubTx, type ClubQuote, type ClubRequest,
} from "../../chain/clubActions";
import type { ProviderPlan } from "../../chain/config";
import { formatAda, formatUtcDateTime, sanitizeOnChainText } from "../../chain/format";
import { checkPendingClub, clearPendingClub, readPendingClub, submitReviewedClub } from "../../chain/pendingClub";
import { Button, isTxUnsettled, txBusyLabel, TxStatus, type TxLifecycleState, type TxReceipt } from "../../ui";
import type { UseWalletResult } from "../../wallet/useWallet";
import { Receipt, ReceiptRow } from "../campaign/Receipt";

export interface ClubWalletProps {
  readonly protocol: ClubProtocol;
  readonly providerPlan: ProviderPlan;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  readonly onRefresh: () => void;
  readonly nowMs: number;
}

function ReviewText({ value, rawHex }: { value: string; rawHex?: string }) {
  const text = sanitizeOnChainText(value);
  return (
    <>
      <bdi>{text}</bdi>
      {rawHex ? <p>Original bytes (invalid UTF-8) · {rawHex}</p> : null}
      {text !== value && <p>Control characters are hidden.</p>}
    </>
  );
}

export function ClubReview({ request, summary }: {
  request: ClubRequest;
  summary: ClubQuote["tx"]["summary"];
}) {
  const { recipients, fee, clubId, campaignId } = summary;
  const terms = request.action === "open" ? summary.nextClub!.terms : request.live.club.terms;
  const sale = request.action === "buy" || request.action === "open";
  const titles = { open: "Open club", buy: "Purchase", vote: "Vote", settle: "Settlement" };
  const roles = { club: "Club balance", developer: "Seller", reserve: "Reserve", grant: "Grant", member: "Member" };
  return (
    <div className="stack-sm">
      <strong>{titles[request.action]} · Preprod</strong>
      <Receipt label="Before you sign">
        <ReceiptRow label="Club ID">{clubId}</ReceiptRow>
        <ReceiptRow label="Campaign ID">{campaignId}</ReceiptRow>
        <ReceiptRow label="Offer"><ReviewText value={terms.offer} rawHex={terms.offerHex} /></ReceiptRow>
        <ReceiptRow label="Seller">{terms.developer}</ReceiptRow>
        {sale && <>
          <ReceiptRow label="Price">{formatAda(terms.price)}</ReceiptRow>
          <ReceiptRow label="Seller per sale">{formatAda(terms.price - terms.perSale)}</ReceiptRow>
          <ReceiptRow label="Club per sale">{formatAda(terms.perSale)}</ReceiptRow>
        </>}
        <ReceiptRow label="Proposal"><ReviewText value={terms.proposal} rawHex={terms.proposalHex} /></ReceiptRow>
        <ReceiptRow label="Proposed grant">{formatAda(terms.grant)}</ReceiptRow>
        <ReceiptRow label="Beneficiary">{terms.beneficiary}</ReceiptRow>
        {request.action === "settle" && (
          <ReceiptRow label="Grant paid">{formatAda(recipients.find(p => p.role === "grant")?.lovelace ?? 0n)}</ReceiptRow>
        )}
        {request.action === "open" && <>
          <ReceiptRow label="Sales close">{formatUtcDateTime(terms.salesClose)}</ReceiptRow>
          <ReceiptRow label="Voting closes">{formatUtcDateTime(terms.voteClose)}</ReceiptRow>
          {terms.members.map(member => (
            <ReceiptRow key={member.refundTo} label={`Member · ${member.units} units`}>{member.refundTo}</ReceiptRow>
          ))}
        </>}
        {request.action === "vote" && (
          <ReceiptRow label={`Vote ${request.approve ? "YES" : "NO"} with key`}>{request.voter}</ReceiptRow>
        )}
        {recipients.map(({ address, lovelace, role }) => (
          <ReceiptRow key={address} label={`${roles[role]} · ${formatAda(lovelace)}`}>{address}</ReceiptRow>
        ))}
        <ReceiptRow label="Network fee you pay">{formatAda(fee)}</ReceiptRow>
        {request.action === "buy" && <ReceiptRow label="You pay now">{formatAda(terms.price + fee)}</ReceiptRow>}
      </Receipt>
      {request.action === "buy" && <p>The seller gets paid immediately. Delivery depends on the seller. There is no automatic refund.</p>}
      {request.action === "vote" && <p>Your public vote replaces any earlier vote from this key.</p>}
    </div>
  );
}

/** Parent forms are keyed by source ID. Keep a pending check across changes of wallet and output. */
export function useClubTransaction(props: ClubWalletProps, source: LiveClub | LiveCampaign) {
  const { protocol, providerPlan, wallet, nowMs, onOpenWalletDialog, onRefresh } = props;
  const [record, setRecord] = useState(() => readPendingClub(source.unit));
  const [state, report] = useState<TxLifecycleState>(() => record
    ? { phase: "submission-uncertain", txHash: record.txHash } : { phase: "idle" });
  const [quote, setQuote] = useState<ClubQuote | null>(null);
  const pending = useRef(false);
  const active = useRef<{ props: ClubWalletProps; source: typeof source } | null>(null);
  useEffect(() => {
    active.current = { props, source };
    return () => { active.current = null; };
  }, [props, source]);

  const busy = txBusyLabel(state);
  const review = quote !== null && state.phase === "idle";
  const original = quote?.request.action === "open" ? quote.request.source : quote?.request.live;
  const sameOutput = original?.utxo.input.txHash === source.utxo.input.txHash &&
    original.utxo.input.outputIndex === source.utxo.input.outputIndex;
  const recovered = !quote && state.phase === "confirmed";
  const locked = busy !== null || review || recovered || (state.phase === "confirmed" && sameOutput) || isTxUnsettled(state);

  const run = async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    report({ phase: "building", label: "Checking the latest Preprod block and wallet." });
    try {
      await work();
    } catch (error) {
      setQuote(null);
      const previous = readPendingClub(source.unit);
      if (previous) {
        setRecord(previous);
        report({ phase: "submission-uncertain", txHash: previous.txHash });
        return;
      }
      const mapped = clubError(error);
      report({ phase: "failed", error: mapped });
      if (mapped.kind === "stale-utxo") onRefresh();
    } finally {
      pending.current = false;
    }
  };

  const prepare = (request: () => ClubRequest) => {
    if (locked) return;
    const session = wallet.session;
    if (!session) return onOpenWalletDialog();
    void run(async () => {
      setQuote(await prepareClubTx(request(), protocol, providerPlan, session));
      report({ phase: "idle" });
    });
  };

  const finish = (receipt: TxReceipt) => {
    report(receipt);
    if (receipt.phase === "confirmed") {
      onRefresh();
      if (receipt.walletSynced && active.current?.props.wallet.session === quote?.session) void wallet.refreshSession();
    }
  };

  const stale = quote && (!sameOutput || quote.session !== wallet.session || quote.plan !== providerPlan ||
    quote.tx.summary.validUntil <= nowMs);
  const sign = () => {
    if (!quote || !review || stale) return;
    const isCurrent = () => active.current?.props.wallet.session === quote.session &&
      active.current.props.providerPlan === quote.plan && active.current.source === source;
    void run(async () => finish(await submitReviewedClub(quote, isCurrent, progress => {
      if (progress.phase === "submitting") setRecord(readPendingClub(source.unit));
      report(progress);
    })));
  };
  const check = () => {
    if (!isTxUnsettled(state)) return;
    void run(async () => {
      report({ ...state, phase: "confirming", acknowledged: state.phase === "submitted" });
      const current = quote?.session === wallet.session && quote.plan === providerPlan ? quote : undefined;
      finish(await checkPendingClub(source.unit, providerPlan, state, current));
    });
  };
  const dismiss = () => {
    if (pending.current || !record) return;
    if (isTxUnsettled(state) && nowMs >= record.validUntil) clearPendingClub(source.unit, state.txHash);
    else if (!recovered) return;
    setQuote(null);
    setRecord(null);
    report({ phase: "idle" });
    onRefresh();
  };

  const status = (
    <>
      {quote && review && (
        <div className="stack-sm">
          {stale ? <p role="alert">The review expired or your wallet or the chain changed. Start a new review.</p> : (
            <>
              <ClubReview request={quote.request} summary={quote.tx.summary} />
              <Button variant="primary" onClick={sign}>Sign in {quote.session.walletName}</Button>
            </>
          )}
          <Button onClick={() => setQuote(null)}>Back</Button>
        </div>
      )}
      <TxStatus state={state} plan={providerPlan} onCheck={check} />
      {record && !record.saved && (isTxUnsettled(state) || busy) && (
        <p role="alert">Tab storage is unavailable. Copy the transaction ID before reloading or closing this page.</p>
      )}
      {record && isTxUnsettled(state) && (
        <div className="stack-sm">
          <p>This tab tracks the original transaction, even if you switch wallets. Other tabs may not warn you.</p>
          {nowMs < record.validUntil
            ? <p>Check again after {formatUtcDateTime(record.validUntil)} if it still hasn’t appeared.</p>
            : <details>
                <summary>Still missing after expiry?</summary>
                <p>Expiry does not rule out an earlier payment. Check the original wallet and Cardanoscan first.
                  Clearing this warning cannot cancel the transaction. Signing again could pay twice.</p>
                <Button onClick={dismiss}>I checked both. Clear warning</Button>
              </details>}
        </div>
      )}
      {record?.openedClubId && state.phase === "confirmed" && (
        <a className="btn btn--primary" href={`#/club/${record.openedClubId}`}>View club</a>
      )}
      {recovered && <Button onClick={dismiss}>Done</Button>}
    </>
  );
  return { prepare, locked, status };
}
