import { describe, expect, it, vi } from "vitest";

import {
  buildAndSignSimpleTx,
  clearSavedWalletId,
  discoverWallets,
  evaluateNetworkMismatch,
  getSavedWalletId,
  LAST_WALLET_STORAGE_KEY,
  readWalletChangeSnapshot,
  saveWalletId,
} from "./cip30";

describe("CIP-30 wallet discovery, persistence, and network checks", () => {
  it("discovers valid CIP-30 wallet entries and sorts them alphabetically", () => {
    const fakeCardano = {
      yoroi: { name: "Yoroi", enable: vi.fn(), apiVersion: "0.1.0" },
      eternl: { name: "Eternl", enable: vi.fn(), icon: "data:image/svg+xml;base64,abc" },
      notAWallet: { version: 1 },
      empty: null,
    };

    const wallets = discoverWallets(fakeCardano);
    expect(wallets.map((w) => w.id)).toEqual(["eternl", "yoroi"]);
    expect(wallets[0]?.name).toBe("Eternl");
    expect(wallets[1]?.name).toBe("Yoroi");
  });

  it("persists and clears the last connected wallet id in storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };

    expect(getSavedWalletId(storage)).toBeNull();
    saveWalletId("lace", storage);
    expect(map.get(LAST_WALLET_STORAGE_KEY)).toBe("lace");
    expect(getSavedWalletId(storage)).toBe("lace");
    clearSavedWalletId(storage);
    expect(getSavedWalletId(storage)).toBeNull();
  });

  it("flags Mainnet wallets clearly when the app targets Preprod", () => {
    expect(evaluateNetworkMismatch(1, "preprod")).toEqual({
      isMainnetWarning: true,
      isWrongNetwork: true,
    });
    expect(evaluateNetworkMismatch(0, "preprod")).toEqual({
      isMainnetWarning: false,
      isWrongNetwork: false,
    });
    expect(evaluateNetworkMismatch(1, "mainnet")).toEqual({
      isMainnetWarning: false,
      isWrongNetwork: false,
    });
  });

  it("reads silent account and network change snapshots", async () => {
    const api = {
      getNetworkId: vi.fn().mockResolvedValue(0),
      getChangeAddress: vi.fn().mockResolvedValue("00abcd"),
      getUtxos: vi.fn().mockResolvedValue([]),
      signTx: vi.fn(),
    };

    const snap = await readWalletChangeSnapshot(api);
    expect(snap).toEqual({ networkId: 0, rawChangeAddressHex: "00abcd" });
  });

  it("refuses to build a Preprod transaction if the wallet switched to Mainnet", async () => {
    const api = {
      getNetworkId: vi.fn().mockResolvedValue(1),
      getChangeAddress: vi.fn().mockResolvedValue("01abcd"),
      getUtxos: vi.fn().mockResolvedValue([]),
      signTx: vi.fn(),
    };

    await expect(
      buildAndSignSimpleTx({
        api,
        expectedNetwork: "preprod",
        providerPlan: {
          kind: "koios-proxy",
          network: "preprod",
          transport: "koios",
          endpoint: "http://localhost:5173/chain",
          label: "Koios public fallback",
          detail: "test",
        },
        recipientAddress: "addr_test1qq",
        lovelace: 2_000_000n,
      }),
    ).rejects.toThrow(/NETWORK_MISMATCH/);
  });
});
