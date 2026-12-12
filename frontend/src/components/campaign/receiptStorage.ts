import { sanitizeOnChainText } from "../../chain/format";

// One public bookmark per key. Concurrent tabs can save different campaigns
// without replacing the whole list. Never persist wallet data or signed CBOR.
const prefix = (policy: string) => `cardao-build:preprod:receipt:${policy}:`;
const idPattern = /^[0-9a-f]{64}$/;

export function readSavedReceipts(policy: string) {
  const receipts: { id: string; title: string }[] = [];
  if (typeof window === "undefined") return receipts;
  try {
    const store = window.localStorage;
    const start = prefix(policy);
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(start)) continue;
      const id = key.slice(start.length);
      if (!idPattern.test(id)) continue;
      const title = sanitizeOnChainText((store.getItem(key) ?? "").slice(0, 64)).trim();
      receipts.push({ id, title: title || "Untitled campaign" });
    }
  } catch {
    // Browsers can disable storage. The public receipt remains available by URL.
    return [];
  }
  return receipts;
}

export function setReceiptSaved(policy: string, id: string, title: string | null): boolean {
  if (!idPattern.test(id) || !/^[0-9a-f]{56}$/.test(policy)) return false;
  const key = prefix(policy) + id;
  try {
    if (title === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, sanitizeOnChainText(title).slice(0, 64));
    return true;
  } catch {
    return false;
  }
}
