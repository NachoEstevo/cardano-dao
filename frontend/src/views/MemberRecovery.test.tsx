import type { CampaignProtocol } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ClubQuote } from "../chain/clubActions";
import { clubTransactions } from "../chain/pendingClub";
import { treasuryTransactions } from "../chain/pendingTreasury";
import type { TreasuryQuote } from "../chain/treasuryActions";
import * as chain from "../chain/useChainRead";
import { mapChainError } from "../wallet/errors";
import { ClubsView } from "./ClubsView";
import { TreasuriesView } from "./TreasuriesView";

const { sign, confirm } = vi.hoisted(() => ({ sign: vi.fn(), confirm: vi.fn() }));
vi.mock("../chain/clubActions", async importOriginal => ({
  ...await importOriginal<typeof import("../chain/clubActions")>(), signClubTx: sign,
}));
vi.mock("../chain/treasuryActions", async importOriginal => ({
  ...await importOriginal<typeof import("../chain/treasuryActions")>(), signTreasuryTx: sign,
}));
vi.mock("../lib/offchain", () => ({ loadOffChainLibrary: async () => ({ confirmCampaignTransaction: confirm }) }));
vi.mock("../chain/provider", () => ({ createMeshProvider: async () => ({}) }));

const plan = {
  kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "",
} as const;
const id = "ea".repeat(32);
const policyId = "bd".repeat(28);
const unit = policyId + id;
const txHash = "af".repeat(32);
const validUntil = Date.now() + 60_000;
const link = "https://preprod.cardanoscan.io/transaction/" + txHash;
const items = new Map<string, string>();
const quote = {
  request: { action: "settle", live: { unit } },
  tx: { txHash, summary: { validUntil }, cbor: "private" },
} as unknown as ClubQuote & TreasuryQuote;

function missingDetail(kind: "club" | "treasury") {
  const props = {
    providerPlan: plan, onOpenWalletDialog: vi.fn(),
    protocolState: { status: "ready", source: "registry", network: "preprod", protocol: {} as CampaignProtocol,
      hashVerification: null, settingsDeployment: null },
    wallet: { wallets: [], status: "idle", session: null, error: null, refreshWallets: vi.fn(),
      connect: vi.fn(), disconnect: vi.fn(), refreshSession: vi.fn(), clearError: vi.fn() },
  } as const;
  const common = { refresh: vi.fn(), loading: false, refreshing: false, lastData: null };
  const unavailable = { ...common, result: { status: "error", error: mapChainError(new Error("Indexing")) } } as const;
  const deployment = { ...common, result: { status: "ready", data: { policyId } } } as const;
  const reads = vi.spyOn(chain, "useChainRead");
  if (kind === "club") {
    reads.mockReturnValueOnce(unavailable).mockReturnValueOnce(deployment);
    return renderToStaticMarkup(<ClubsView {...props} id={id} />);
  }
  reads.mockReturnValueOnce(deployment).mockReturnValueOnce(unavailable);
  return renderToStaticMarkup(<TreasuriesView {...props} route={{ kind: "treasury", id }} />);
}

beforeEach(() => {
  vi.stubGlobal("window", { sessionStorage: {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  } });
});

afterEach(() => {
  clubTransactions.clear(unit, txHash);
  treasuryTransactions.clear(unit, txHash);
  items.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(["club", "treasury"] as const)("recovers a %s settlement without a live output, archive or wallet", async kind => {
  const transactions = kind === "club" ? clubTransactions : treasuryTransactions;
  sign.mockImplementationOnce(async (_, __, progress) => {
    progress({ phase: "submitting", txHash });
    throw new Error("Connection interrupted");
  });
  const pending = await transactions.submit(quote, () => true, vi.fn());
  const html = missingDetail(kind);
  expect(html).toContain(link);
  expect(html.match(/Check again/g)).toHaveLength(1);
  expect(html).not.toMatch(/Review settlement|Sign in/);

  confirm.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(undefined);
  expect(await transactions.check(unit, plan, pending)).toEqual(pending);
  expect(await transactions.check(unit, plan, pending)).toEqual({ phase: "confirmed", txHash });
  expect(confirm).toHaveBeenLastCalledWith(txHash, expect.anything());
  const refreshed = missingDetail(kind);
  expect(refreshed).toContain("Confirmed on chain");
  expect(refreshed).toContain(link);
  expect(refreshed).not.toContain("Check again");
  expect(sign).toHaveBeenCalledOnce();
  expect(items.size).toBe(1);
  expect([...items.values()].join("")).not.toContain("private");
});

it("preserves an immediately confirmed closing hash across reload without trusting a stored success flag", async () => {
  sign.mockImplementationOnce(async (_, __, progress) => {
    progress({ phase: "submitting", txHash });
    return { phase: "confirmed", txHash };
  });
  await treasuryTransactions.submit(quote, () => true, vi.fn());
  expect(missingDetail("treasury")).toContain("Confirmed on chain");
  // Recreate a reload: only tab storage survives, never the in-memory verification.
  const key = `rally:preprod:treasury:${unit}`;
  const saved = JSON.parse(items.get(key)!);
  expect(saved).toStrictEqual({ txHash, validUntil, settlement: true });
  treasuryTransactions.clear(unit, txHash);
  items.set(key, JSON.stringify({ ...saved, confirmed: true }));
  const reloaded = missingDetail("treasury");
  expect(reloaded).toContain(link);
  expect(reloaded).toContain("Check again");
  expect(reloaded).not.toContain("Confirmed on chain");
  await expect(treasuryTransactions.submit(quote, () => true, vi.fn())).rejects.toThrow(/pending/);
  expect(sign).toHaveBeenCalledOnce();
});
