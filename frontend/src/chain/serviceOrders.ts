import type { ServicePurchase } from "cardao-build-off-chain";

export type LocalOrder = { state: "pending"; challenge: string; expiresAt: number }
  | { state: "accepted"; acceptedAt: number };

export class ServiceOrderError extends Error {}

const table = "orders";
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("rally-preprod-service-orders", 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore(table);
    open.onblocked = () => { blocked = true; reject(new Error("Blocked.")); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      if (blocked) open.result.close();
      else {
        open.result.onversionchange = () => open.result.close();
        resolve(open.result);
      }
    };
  });
}

function decodeOrder(value: unknown): LocalOrder | null {
  if (value === undefined) return null;
  if (value && typeof value === "object" && "state" in value) {
    if (value.state === "accepted" && "acceptedAt" in value && typeof value.acceptedAt === "number" &&
        Number.isSafeInteger(value.acceptedAt) && value.acceptedAt > 0) {
      return { state: "accepted", acceptedAt: value.acceptedAt };
    }
    if (value.state === "pending" && "challenge" in value && "expiresAt" in value &&
        typeof value.challenge === "string" && value.challenge.length > 0 && value.challenge.length <= 640 &&
        typeof value.expiresAt === "number" && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0) {
      return { state: "pending", challenge: value.challenge, expiresAt: value.expiresAt };
    }
  }
  throw new ServiceOrderError("This order record is unreadable. Check your service records before delivering.");
}

/** Complete cryptography before opening a transaction. Re-read and update in
 * one transaction so two tabs cannot both accept the same sale. No signatures,
 * wallet data or contact information belong here. */
async function withOrder(
  purchase: ServicePurchase, update?: (previous: LocalOrder | null) => LocalOrder,
): Promise<LocalOrder | null> {
  const key = [purchase.history.id, purchase.saleTxHash];
  if (!key.every(hash => /^[a-f0-9]{64}$/.test(hash))) throw new ServiceOrderError("Invalid purchase ID.");
  let db: IDBDatabase | undefined;
  try {
    db = await database();
    const tx = db.transaction(table, update ? "readwrite" : "readonly");
    return await new Promise<LocalOrder | null>((resolve, reject) => {
      const store = tx.objectStore(table);
      let result: LocalOrder | null = null;
      let error: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(error ?? tx.error);
      const read = store.get(key);
      read.onsuccess = () => {
        try {
          result = decodeOrder(read.result);
          if (update) {
            result = update(result);
            store.put(result, key);
          }
        } catch (cause) {
          error = cause;
          tx.abort();
        }
      };
    });
  } catch (error) {
    if (error instanceof ServiceOrderError) throw error;
    throw new ServiceOrderError("Cannot check orders in this browser. Use your original profile and allow site storage.");
  } finally {
    db?.close();
  }
}

export function readLocalOrder(purchase: ServicePurchase) {
  return withOrder(purchase);
}

function current(order: LocalOrder | null, expected: string | null, active: () => boolean) {
  if (order?.state === "accepted") throw new ServiceOrderError("This purchase has already been accepted here.");
  if ((order?.challenge ?? null) !== expected || !active()) {
    throw new ServiceOrderError("The request or wallet changed. Reload the order before continuing.");
  }
}

export function recordInvitation(
  purchase: ServicePurchase, expected: string | null, challenge: string, expiresAt: number, active: () => boolean,
) {
  return withOrder(purchase, order => {
    current(order, expected, active);
    if (expiresAt <= Date.now()) throw new ServiceOrderError("The invitation expired. Create a new one.");
    return { state: "pending", challenge, expiresAt };
  });
}

/** Called only after the seller verifies the exact response with the SDK. */
export function acceptVerifiedOrder(
  purchase: ServicePurchase, challenge: string, expiresAt: number, active: () => boolean,
) {
  return withOrder(purchase, order => {
    current(order, challenge, active);
    const acceptedAt = Date.now();
    if (order?.state !== "pending" || order.expiresAt !== expiresAt || expiresAt <= acceptedAt) {
      throw new ServiceOrderError("The request expired or changed. Verify the current request again.");
    }
    return { state: "accepted", acceptedAt };
  });
}
