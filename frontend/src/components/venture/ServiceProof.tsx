import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ServicePurchase, VentureHistory } from "cardao-build-off-chain";
import type { ProviderPlan } from "../../chain/config";
import { formatAda, formatUtcDateTime, shortenHash } from "../../chain/format";
import { ownsPaymentKey } from "../../chain/memberWallet";
import {
  acceptOrder, answerInvitation, issueInvitation, prepareInvitation, reviewInvitation, type ServiceSession,
} from "../../chain/serviceClaims";
import { readLocalOrder, ServiceOrderError } from "../../chain/serviceOrders";
import { useChainRead } from "../../chain/useChainRead";
import { Button, CopyButton } from "../../ui";
import type { ConnectedWalletSession } from "../../wallet/cip30";

type Props = {
  history: VentureHistory;
  plan: ProviderPlan;
  wallet: ConnectedWalletSession | null;
  now: number;
  connect: () => void;
};
type ActionProps = Pick<Props, "plan" | "now"> & { wallet: ConnectedWalletSession; purchase: ServicePurchase };

function useOrderAction({ purchase, plan, wallet }: ActionProps) {
  const context = useMemo(() => ({ purchase, plan, wallet }), [purchase, plan, wallet]);
  const active = useRef<typeof context | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    active.current = context;
    return () => { active.current = null; };
  }, [context]);

  async function run<T>(work: (session: ServiceSession) => Promise<T>, done: (result: T) => void, fallback: string) {
    if (pending.current) return;
    const current = () => context === active.current;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await work({ current, wallet, plan });
      if (current()) done(result);
    } catch (cause) {
      if (current()) setError(cause instanceof ServiceOrderError ? cause.message : fallback);
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return { run, busy, status: error ? <p role="alert">{error}</p> : busy ? <p role="status">Checking the order…</p> : null };
}

function Message({ text, expiresAt }: { text: string; expiresAt: number }) {
  return (
    <div className="stack-xs">
      <p>Check this exact message in your wallet. Decline any request to send a transaction.</p>
      <label className="field">
        <span>Message to sign · Expires {formatUtcDateTime(expiresAt)}</span>
        <textarea className="field__input" rows={5} readOnly value={text} />
      </label>
    </div>
  );
}

function PrivateCode({ title, value }: { title: string; value: string }) {
  return (
    <div className="stack-xs">
      <p>Send this code only in the same trusted private conversation. It contains a signed public address.</p>
      <label className="field">
        <span>{title}</span>
        <textarea className="field__input" rows={3} readOnly value={value} spellCheck={false} />
      </label>
      <div><CopyButton value={value} label={`Copy ${title.toLowerCase()}`} /></div>
    </div>
  );
}

const failed = "The message could not be signed or verified. Check the account, network, invitation and expiry before retrying.";

function Customer(props: ActionProps) {
  const { purchase, now, wallet } = props;
  const { run, busy, status } = useOrderAction(props);
  const [code, setCode] = useState("");
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewInvitation>> | null>(null);
  const [response, setResponse] = useState("");
  const expired = !!review && now >= review.expiresAt;
  return (
    <fieldset className="stack-sm" disabled={busy}>
      <legend>Request your service</legend>
      <p>Contact the seller through the agreed channel and give them the purchase ID above. Ask for a signed invitation.</p>
      <label className="field">
        <span>Seller invitation</span>
        <textarea className="field__input" value={code} rows={3} autoComplete="off" spellCheck={false}
          onChange={e => { setReview(null); setResponse(""); setCode(e.target.value); }} />
      </label>
      {!review ? <Button disabled={!code || code.length > 2450}
        onClick={() => void run(() => reviewInvitation(purchase, code), setReview,
          "We could not verify this invitation. Check the seller, purchase and time, then ask for a fresh code.")}>
        Check seller signature</Button>
        : expired ? <p role="alert">This invitation expired. Ask for a new one.</p>
        : response ? <PrivateCode title="Buyer response" value={response} /> : <>
          <p>Seller signature verified for this purchase.</p>
          <Message text={review.challenge} expiresAt={review.expiresAt} />
          <Button onClick={() => void run(s => answerInvitation(purchase, code, review.challenge, s), setResponse, failed)}>
            Sign request in {wallet.walletName}</Button>
        </>}
      {code.length > 2450 && <p role="alert">Paste one complete invitation of at most 2,450 characters.</p>}
      {status}
    </fieldset>
  );
}

function Seller(props: ActionProps) {
  const { purchase, now, wallet } = props;
  const { run, busy, status } = useOrderAction(props);
  const read = useMemo(() => () => readLocalOrder(purchase), [purchase]);
  const { result, refresh, refreshing } = useChainRead(read);
  const [draft, setDraft] = useState<Awaited<ReturnType<typeof prepareInvitation>> | null>(null);
  const [invitation, setInvitation] = useState("");
  const [answer, setAnswer] = useState("");
  const order = result?.status === "ready" ? result.data : null;
  const pending = order?.state === "pending" && order.expiresAt > now ? order : null;
  const reset = () => { setAnswer(""); setDraft(null); setInvitation(""); void refresh(); };
  return (
    <fieldset className="stack-sm" disabled={busy || refreshing}>
      <legend>Verify a customer</legend>
      <p>Use one browser profile for all orders. This register is local. Other devices and cleared storage can miss previous acceptances.
        Check your own order records before delivery.</p>
      {result?.status === "error" ? <p role="alert">This browser cannot read the order register. Check site storage.</p>
        : !result || refreshing ? <p role="status">Opening the local order register…</p>
        : order?.state === "accepted"
          ? <p role="status">Accepted here on {formatUtcDateTime(order.acceptedAt)}. Check your delivery records before sending anything again.</p>
          : <>
            {draft ? <>
              {draft.expiresAt > now ? <>
                <Message text={draft.message} expiresAt={draft.expiresAt} />
                {draft.previous && <p>Signing replaces this browser’s previous invitation for the sale.</p>}
                <Button onClick={() => void run(s => issueInvitation(purchase, draft, s), code => {
                  setDraft(null); setInvitation(code); setAnswer(""); void refresh();
                }, failed)}>Sign invitation in {wallet.walletName}</Button>
              </> : <p role="alert">This invitation expired.</p>}
              <Button onClick={() => setDraft(null)}>Cancel invitation draft</Button>
            </> : <>
              {order?.state === "pending" && !pending && <p>The previous invitation expired.</p>}
              {pending && <>
                {invitation && <PrivateCode title="Seller invitation" value={invitation} />}
                <p>Current request expires {formatUtcDateTime(pending.expiresAt)}. Accepting records this purchase as used here.
                  Arrange delivery in the same conversation.</p>
                <label className="field">
                  <span>Signed buyer response</span>
                  <textarea className="field__input" value={answer} rows={3} autoComplete="off"
                    spellCheck={false} onChange={e => setAnswer(e.target.value)} />
                </label>
                {answer.length > 2304 && <p role="alert">Paste one response of at most 2,304 characters.</p>}
                <Button disabled={!answer || answer.length > 2304} onClick={() => void run(
                  s => acceptOrder(purchase, pending.challenge, answer, s), reset,
                  "Buyer verification failed. Check the wallet, sale, invitation and response. No delivery was confirmed.")}>
                  Verify signature and mark accepted here</Button>
              </>}
              <Button onClick={() => void run(() => prepareInvitation(purchase), setDraft, "Could not prepare the invitation.")}>
                {pending ? "Prepare a replacement invitation" : "Prepare a 10-minute invitation"}</Button>
            </>}
          </>}
      {status}
      <div><Button size="sm" onClick={reset}>Reload order</Button></div>
    </fieldset>
  );
}

export function ServiceProof({ history, plan, wallet, now, connect }: Props) {
  const sales = useMemo(() => history.events.filter(e => e.action === "buy"), [history]);
  const first = history.events[0];
  const seller = first?.action === "open" && ownsPaymentKey(wallet, first.developer);
  const visible = seller || !wallet ? sales : sales.filter(s => ownsPaymentKey(wallet, s.buyer));
  const [selected, select] = useState("");
  const sale = visible.find(s => s.txHash === selected) ?? visible[0];
  const purchase = useMemo(() => sale && ({ history, saleTxHash: sale.txHash }), [history, sale]);
  if (!sales.length) return null;
  const part = purchase && wallet ? { wallet, plan, now, purchase } : null;
  return (
    <section className="stack-sm" aria-label="Verify service purchase">
      <h2 className="section-title">Claim a purchased service</h2>
      <p>The seller and buyer sign messages to prove control of their keys. No new payment or network fee.
        Verification does not guarantee delivery.</p>
      {!wallet ? <Button onClick={connect}>Connect a buyer or seller wallet</Button>
        : wallet.isWrongNetwork || wallet.expectedNetwork !== "preprod" ? <p>Connect a Preprod wallet.</p>
        : !part || !sale ? <p>This wallet has no recorded purchases here. Connect the original buyer or seller key.</p>
        : <>
          {visible.length > 1 && <label className="field"><span>Select a purchase</span>
            <select className="field__input" value={sale.txHash} onChange={e => select(e.target.value)}>
              {visible.map(s => <option value={s.txHash} key={s.txHash}>{shortenHash(s.txHash)} · {shortenHash(s.buyer)}</option>)}
            </select>
          </label>}
          <div key={`${sale.txHash}:${wallet.walletId}:${wallet.rawChangeAddressHex}`} className="stack-sm">
            <p>Paid · {formatAda(sale.amount)} · Buyer key · {shortenHash(sale.buyer)}</p>
            <div><CopyButton label={`Copy purchase ID · ${shortenHash(sale.txHash)}`} value={sale.txHash} /></div>
            {seller && <Seller {...part} />}
            {ownsPaymentKey(wallet, sale.buyer) && <Customer {...part} />}
          </div>
        </>}
    </section>
  );
}
