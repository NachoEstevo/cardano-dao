import { loadOffChainLibrary } from "../lib/offchain";
import type { TxLifecycleState, TxReceipt } from "../ui/TxStatus";
import { waitForWalletSpend } from "../wallet/cip30";
import type { ClubQuote } from "./clubActions";
import type { ProviderPlan } from "./config";
import { createMeshProvider } from "./provider";
import type { TreasuryQuote } from "./treasuryActions";
import type { VentureQuote } from "./ventureActions";

export type MemberQuote = ClubQuote | TreasuryQuote | VentureQuote;

type Pending = { txHash: string; validUntil: number; openedId?: string; settlement?: true };
const hash = /^[a-f0-9]{64}$/;
// Public transactions normally expire within two hours. Reject corrupt
// future dates that could otherwise disable the form indefinitely.
const maxFutureMs = 24 * 60 * 60 * 1000;

function parse(value: unknown, openedField: string): Pending | null {
  if (!value || typeof value !== "object" || !("txHash" in value) || !("validUntil" in value)) return null;
  const { txHash, validUntil } = value;
  const openedId: unknown = Reflect.get(value, openedField);
  if (typeof txHash !== "string" || !hash.test(txHash) ||
      typeof validUntil !== "number" || !Number.isSafeInteger(validUntil) || validUntil <= 0 ||
      validUntil > Date.now() + maxFutureMs ||
      (openedId !== undefined && (typeof openedId !== "string" || !hash.test(openedId)))) return null;
  return { txHash, validUntil, openedId, settlement: "settlement" in value && value.settlement === true ? true : undefined };
}

/** Check the original hash without signing or submitting a second time. */
export async function checkReviewedTransaction(quote: MemberQuote, receipt: TxReceipt): Promise<TxReceipt> {
  try {
    await quote.chain.offchain.confirmCampaignTransaction(receipt.txHash, quote.chain.provider);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "SCRIPT_FAILED") {
      return { ...receipt, phase: "rejected" };
    }
    return receipt;
  }
  const walletSynced = await waitForWalletSpend(quote.session, quote.tx.built.inputs);
  return { ...receipt, phase: "confirmed", walletSynced };
}

/** Keep one outstanding payment per source across changes of wallet and state output.
 * An opening has no treasury or project ID until its seed has been selected. */
export function memberTransactions<Quote extends MemberQuote>(
  kind: "club" | "treasury" | "venture",
  identify: (quote: Quote) => { unit: string; openedId?: string },
  sign: (quote: Quote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void) => Promise<TxReceipt>,
) {
  const fallback = new Map<string, Pending>();
  // A settlement consumes the last output. Preserve its public hash until the
  // tab closes, but never trust storage as proof of confirmation after reload.
  const confirmed = new Map<string, string>();
  const openedField = { club: "openedClubId", treasury: "openedTreasuryId", venture: "openedVentureId" }[kind];

  function key(unit: string) {
    const opening = kind !== "club" && unit === "open";
    if (!opening && !/^[a-f0-9]{120}$/.test(unit)) {
      throw new Error("Invalid transaction source.");
    }
    return `rally:preprod:${kind}:${unit}`;
  }

  function lookup(unit: string) {
    const memory = fallback.get(unit);
    if (memory) return { ...memory, saved: false };
    try {
      const raw = window.sessionStorage.getItem(key(unit));
      if (!raw) return null;
      const record = parse(JSON.parse(raw), openedField);
      return record ? { ...record, saved: true } : null;
    } catch {
      return null;
    }
  }

  function read(unit: string) {
    const record = lookup(unit);
    return record && { ...record, confirmed: confirmed.get(unit) === record.txHash };
  }

  function clear(unit: string, txHash: string) {
    if (confirmed.get(unit) === txHash) confirmed.delete(unit);
    if (fallback.get(unit)?.txHash === txHash) fallback.delete(unit);
    if (read(unit)?.txHash !== txHash) return;
    try {
      window.sessionStorage.removeItem(key(unit));
    } catch {
      // A later visit may need to check the same hash again.
    }
  }

  function settle(unit: string, receipt: TxReceipt) {
    if (receipt.phase === "confirmed" || receipt.phase === "rejected") {
      const record = read(unit);
      if (record?.txHash === receipt.txHash && record.settlement && receipt.phase === "confirmed") {
        confirmed.set(unit, receipt.txHash);
      } else clear(unit, receipt.txHash);
    }
    return receipt;
  }

  function save(unit: string, record: Pending) {
    const storageKey = key(unit);
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({
        txHash: record.txHash, validUntil: record.validUntil, [openedField]: record.openedId, settlement: record.settlement,
      }));
      if (read(unit)?.txHash === record.txHash) return;
    } catch {
      // Keep navigation safe even where browser storage is disabled.
    }
    fallback.set(unit, record);
  }

  /** Record only the public receipt before submitCampaignTx makes its first send. */
  async function submit(
    quote: Quote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
  ): Promise<TxReceipt> {
    const { tx } = quote;
    const { unit, openedId } = identify(quote);
    if (read(unit)) throw new Error("A transaction is pending.");
    let sending = false;
    try {
      const receipt = await sign(quote, isCurrent, state => {
        if (state.phase === "submitting") {
          if (!isCurrent() || read(unit)) throw new Error("The transaction review changed.");
          if (Date.now() >= tx.summary.validUntil) throw new Error("EXPIRED");
          const record = parse({
            txHash: state.txHash, validUntil: tx.summary.validUntil, openedId,
            settlement: quote.request.action === "settle" || tx.summary.closed,
          }, "openedId");
          if (!record || record.txHash !== tx.txHash) throw new Error("Invalid transaction ID.");
          save(unit, record);
          sending = true;
        }
        report(state);
      });
      return settle(unit, receipt);
    } catch (error) {
      if (!sending) throw error;
      return { phase: "submission-uncertain", txHash: tx.txHash };
    }
  }

  /** A restored check needs only the current Preprod reader and the original hash. */
  async function check(
    unit: string, plan: ProviderPlan, receipt: TxReceipt, currentQuote?: Quote,
  ): Promise<TxReceipt> {
    const { txHash } = receipt;
    if (plan.kind === "devnet" || plan.network !== "preprod" || !hash.test(txHash)) {
      return receipt;
    }
    try {
      if (currentQuote?.tx.txHash === txHash && currentQuote.plan === plan) {
        return settle(unit, await checkReviewedTransaction(currentQuote, receipt));
      }
      const [lib, provider] = await Promise.all([loadOffChainLibrary(), createMeshProvider(plan)]);
      await lib.confirmCampaignTransaction(txHash, provider);
      return settle(unit, { ...receipt, phase: "confirmed" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "SCRIPT_FAILED") {
        return settle(unit, { ...receipt, phase: "rejected" });
      }
      return receipt;
    }
  }

  return { kind, read, clear, submit, check };
}
