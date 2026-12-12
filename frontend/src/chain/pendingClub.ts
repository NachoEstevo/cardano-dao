import { loadOffChainLibrary } from "../lib/offchain";
import type { TxLifecycleState, TxReceipt } from "../ui/TxStatus";
import { checkClubTx, signClubTx, type ClubQuote } from "./clubActions";
import type { ProviderPlan } from "./config";
import { createMeshProvider } from "./provider";

type PendingClub = { txHash: string; validUntil: number; openedClubId?: string };
const fallback = new Map<string, PendingClub>();
const hash = /^[a-f0-9]{64}$/;
// Public club transactions normally expire within two hours. Reject corrupt
// future dates that could otherwise disable the form indefinitely.
const maxFutureMs = 24 * 60 * 60 * 1000;

// The unit includes the policy and stable source ID. A new output or wallet must
// not hide a possible payment on the same club.
function key(unit: string) {
  if (!/^[a-f0-9]{120}$/.test(unit)) throw new Error("Invalid club transaction source.");
  return `rally:preprod:club:${unit}`;
}

function parse(value: unknown): PendingClub | null {
  if (!value || typeof value !== "object" || !("txHash" in value) || !("validUntil" in value)) return null;
  const { txHash, validUntil } = value;
  const openedClubId = "openedClubId" in value ? value.openedClubId : undefined;
  if (typeof txHash !== "string" || !hash.test(txHash) ||
      typeof validUntil !== "number" || !Number.isSafeInteger(validUntil) || validUntil <= 0 ||
      validUntil > Date.now() + maxFutureMs ||
      (openedClubId !== undefined && (typeof openedClubId !== "string" || !hash.test(openedClubId)))) return null;
  return { txHash, validUntil, openedClubId };
}

export function readPendingClub(unit: string) {
  const memory = fallback.get(unit);
  if (memory) return { ...memory, saved: false };
  try {
    const raw = window.sessionStorage.getItem(key(unit));
    const record = raw && parse(JSON.parse(raw));
    return record ? { ...record, saved: true } : null;
  } catch {
    return null;
  }
}

export function clearPendingClub(unit: string, txHash: string) {
  if (fallback.get(unit)?.txHash === txHash) fallback.delete(unit);
  if (readPendingClub(unit)?.txHash !== txHash) return;
  try {
    window.sessionStorage.removeItem(key(unit));
  } catch {
    // A later visit may need to check the same hash again.
  }
}

function settle(unit: string, receipt: TxReceipt) {
  if (receipt.phase === "confirmed" || receipt.phase === "rejected") clearPendingClub(unit, receipt.txHash);
  return receipt;
}

function save(unit: string, record: PendingClub) {
  const storageKey = key(unit);
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(record));
    if (readPendingClub(unit)?.txHash === record.txHash) return;
  } catch {
    // Keep navigation safe even where browser storage is disabled.
  }
  fallback.set(unit, record);
}

/** Record only the public receipt before submitCampaignTx makes its first send. */
export async function submitReviewedClub(
  quote: ClubQuote, isCurrent: () => boolean, report: (state: TxLifecycleState) => void,
): Promise<TxReceipt> {
  const { request, tx } = quote;
  const { unit } = request.action === "open" ? request.source : request.live;
  if (readPendingClub(unit)) throw new Error("A club transaction is pending.");
  let sending = false;
  try {
    const receipt = await signClubTx(quote, isCurrent, state => {
      if (state.phase === "submitting") {
        if (!isCurrent() || readPendingClub(unit)) throw new Error("The club review changed.");
        if (Date.now() >= tx.summary.validUntil) throw new Error("EXPIRED");
        const record = parse({
          txHash: state.txHash, validUntil: tx.summary.validUntil,
          openedClubId: request.action === "open" ? tx.summary.clubId : undefined,
        });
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
export async function checkPendingClub(
  unit: string, plan: ProviderPlan, receipt: TxReceipt, currentQuote?: ClubQuote,
): Promise<TxReceipt> {
  const { txHash } = receipt;
  if (plan.kind === "devnet" || plan.network !== "preprod" || !hash.test(txHash)) {
    return receipt;
  }
  try {
    if (currentQuote?.tx.txHash === txHash) return settle(unit, await checkClubTx(currentQuote, receipt));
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
