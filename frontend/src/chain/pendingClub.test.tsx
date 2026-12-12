import type { ClubProtocol, LiveClub } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { ClubActions } from "../components/club/ClubActions";
import * as wallet from "../wallet/cip30";
import type { ClubQuote } from "./clubActions";
import { checkPendingClub, clearPendingClub, readPendingClub, submitReviewedClub } from "./pendingClub";
import * as providers from "./provider";

const { send, confirm } = vi.hoisted(() => ({ send: vi.fn(), confirm: vi.fn() }));
vi.mock("../lib/offchain", () => ({
  loadOffChainLibrary: async () => ({ submitSignedTx: send, confirmCampaignTransaction: confirm }),
}));

const unit = "aa".repeat(28) + "bb".repeat(32);
const txHash = "cc".repeat(32);
const storageKey = `rally:preprod:club:${unit}`;
const validUntil = Date.now() + 60_000;
const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;

function tab() {
  const items = new Map<string, string>();
  vi.stubGlobal("window", { sessionStorage: {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  } });
  return items;
}

function renderClub(nowMs = Date.now()) {
  const live = {
    id: unit.slice(56), unit, utxo: { input: { txHash: "dd".repeat(32), outputIndex: 0 } },
    club: { terms: { price: 10_000_000n, salesClose: validUntil + 60_000 } },
  } as LiveClub;
  return renderToStaticMarkup(<ClubActions live={live} protocol={{} as ClubProtocol}
    wallet={{ wallets: [], status: "idle", session: null, error: null, refreshWallets: vi.fn(),
      connect: vi.fn(), disconnect: vi.fn(), refreshSession: vi.fn(), clearError: vi.fn() }}
    nowMs={nowMs} providerPlan={plan} onRefresh={vi.fn()} onOpenWalletDialog={vi.fn()} />);
}

// Exercise the real signClubTx and submitCampaignTx with offline wallet and provider boundaries.
function purchase() {
  const now = Date.now();
  vi.spyOn(providers, "fetchChainTip").mockResolvedValue({
    blockHash: "aa".repeat(32), blockTimeMs: now, checkedAtMs: now, slot: 1, height: 1, epoch: 1,
  });
  vi.spyOn(wallet, "verifyWalletIdentityBeforeSign").mockResolvedValue(undefined);
  const sign = vi.fn();
  const live = {
    unit, id: unit.slice(56), lovelace: 10_000_000n, club: { terms: { offer: "private" } },
    utxo: { input: { txHash: "ee".repeat(32), outputIndex: 1 }, output: { plutusData: "01" } },
  };
  const provider = {} as providers.MeshChainProvider;
  vi.spyOn(providers, "createMeshProvider").mockResolvedValue(provider);
  const quote = {
    plan, protocol: {}, request: { action: "buy", live },
    session: { api: {}, walletName: "private", address: "private" },
    tx: { built: { sign }, txHash, cbor: "private", summary: { validUntil, validFrom: now, fee: 10n } },
    chain: { provider, offchain: { getClub: async () => live } },
  } as unknown as ClubQuote;
  return { quote, sign, provider };
}

afterEach(() => {
  clearPendingClub(unit, txHash);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("blocks a second purchase after reload and offers the original hash without connecting a wallet", () => {
  const items = tab();
  items.set(storageKey, JSON.stringify({ txHash, validUntil }));
  const html = renderClub();
  expect(html).not.toContain("Review purchase");
  expect(html).toContain("Check again");
  expect(html).toContain(`https://preprod.cardanoscan.io/transaction/${txHash}`);
  expect(html).not.toContain("Clear warning");
  const expired = renderClub(validUntil);
  expect(expired).not.toContain("Review purchase");
  expect(expired).toContain("Clear warning");
  expect(expired).toContain("Signing again could pay twice");
});

it("records the public hash before an interrupted send and checks that hash without signing twice", async () => {
  const items = tab();
  const { quote, sign, provider } = purchase();
  let atSend: string | undefined;
  send.mockImplementation(() => {
    atSend = items.get(storageKey);
    throw new Error("connection interrupted");
  });
  const receipt = await submitReviewedClub(quote, () => true, vi.fn());
  expect(receipt).toEqual({ phase: "submission-uncertain", txHash });
  expect(JSON.parse(atSend!)).toStrictEqual({ txHash, validUntil });
  expect(items.size).toBe(1);
  expect(readPendingClub("ff".repeat(60))).toBeNull();
  await expect(submitReviewedClub(quote, () => true, vi.fn())).rejects.toThrow();
  confirm.mockRejectedValueOnce(new Error("offline"));
  expect(await checkPendingClub(unit, plan, receipt)).toEqual(receipt);
  expect(readPendingClub(unit)?.txHash).toBe(txHash);
  expect(await checkPendingClub(unit, plan, receipt)).toEqual({ phase: "confirmed", txHash });
  expect(items.has(storageKey)).toBe(false);
  expect(confirm).toHaveBeenLastCalledWith(txHash, provider);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});

it("ignores malformed records and never lets a late result remove a newer transaction", async () => {
  const items = tab();
  for (const raw of ["{", JSON.stringify({ txHash: "bad", validUntil }),
    JSON.stringify({ txHash, validUntil: "never" }), JSON.stringify({ txHash, validUntil, openedClubId: "../" })]) {
    items.set(storageKey, raw);
    expect(readPendingClub(unit)).toBeNull();
  }
  items.set(storageKey, JSON.stringify({ txHash, validUntil }));
  clearPendingClub(unit, "00".repeat(32));
  expect(readPendingClub(unit)?.txHash).toBe(txHash);
  purchase();
  confirm.mockRejectedValueOnce({ code: "SCRIPT_FAILED" });
  const rejected = await checkPendingClub(unit, plan, { phase: "submitted", txHash });
  expect(rejected).toEqual({ phase: "rejected", txHash });
  expect(items.has(storageKey)).toBe(false);
  expect(renderClub()).toContain("Review purchase");
});

it("protects navigation and warns about reload when tab storage is disabled", async () => {
  vi.stubGlobal("window", { get sessionStorage() { throw new Error("blocked"); } });
  const { quote } = purchase();
  send.mockRejectedValueOnce({ code: "SUBMIT_FAILED" });
  confirm.mockRejectedValueOnce(new Error("offline"));
  await submitReviewedClub(quote, () => true, vi.fn());
  const html = renderClub();
  expect(html).toContain("Copy the transaction ID");
  expect(html).not.toContain("Review purchase");
  clearPendingClub(unit, txHash);
  expect(renderClub()).toContain("Review purchase");
});

it.each(["wallet or page change", "expiry"])("stops before sending after %s during signature", async reason => {
  const items = tab();
  const { quote, sign } = purchase();
  let active = true;
  sign.mockImplementation(() => {
    if (reason === "expiry") vi.spyOn(Date, "now").mockReturnValue(validUntil);
    else active = false;
  });
  await expect(submitReviewedClub(quote, () => active, vi.fn())).rejects.toThrow();
  expect(sign).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(items.size).toBe(0);
});
