import { describe, expect, it, vi } from "vitest";

import {
  buildAndSignSimpleTx,
  clearSavedWalletId,
  connectCip30Wallet,
  discoverWallets,
  evaluateNetworkMismatch,
  extractPaymentKeyHashFromHex,
  getSavedWalletId,
  LAST_WALLET_STORAGE_KEY,
  readWalletChangeSnapshot,
  saveWalletId,
  signPartialTx,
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

  it("extracts 28-byte payment key hashes from Shelley base and enterprise hex addresses", () => {
    const keyHash = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c";
    const stakeHash = "11".repeat(28);
    // Type 0 (base key/key, testnet network 0) -> header 0x00
    expect(extractPaymentKeyHashFromHex(`00${keyHash}${stakeHash}`)).toBe(keyHash);
    // Type 6 (enterprise key, testnet network 0) -> header 0x60
    expect(extractPaymentKeyHashFromHex(`60${keyHash}`)).toBe(keyHash);
    // Type 7 (enterprise script, testnet network 0) -> header 0x70
    expect(extractPaymentKeyHashFromHex(`70${keyHash}`)).toBeNull();
    // Type 4 (pointer address) -> header 0x40
    expect(extractPaymentKeyHashFromHex(`40${keyHash}000000`)).toBeNull();
  });

  it("connects a 0-ADA / 0-UTxO wallet in pure-cosigner mode with paymentKeyHash", async () => {
    const keyHash = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c";
    const rawEnterpriseHex = `60${keyHash}`;
    const api = {
      getNetworkId: vi.fn().mockResolvedValue(0),
      getChangeAddress: vi.fn().mockResolvedValue(rawEnterpriseHex),
      getUtxos: vi.fn().mockResolvedValue([]),
      signTx: vi.fn(),
    };

    const session = await connectCip30Wallet({
      extension: { id: "cosigner", name: "Cosigner Wallet", enable: async () => api },
      expectedNetwork: "preprod",
    });

    expect(session.isPureCosigner).toBe(true);
    expect(session.utxoCount).toBe(0);
    expect(session.balanceLovelace).toBe(0n);
    expect(session.paymentKeyHash).toBe(keyHash);
    expect(session.address.startsWith("addr_test1")).toBe(true);
    expect(session.isWrongNetwork).toBe(false);
  }, 20_000);

  it("signs partial transactions via CIP-30 signTx(txHex, true) and maps user decline", async () => {
    const api = {
      signTx: vi.fn().mockResolvedValue("a1008182"),
    };
    const witness = await signPartialTx(api, "84a0a0f5f6");
    expect(api.signTx).toHaveBeenCalledWith("84a0a0f5f6", true);
    expect(witness).toBe("a1008182");

    const decliningApi = {
      signTx: vi.fn().mockRejectedValue({ code: 2, info: "User declined to sign" }),
    };
    await expect(signPartialTx(decliningApi, "84a0a0f5f6")).rejects.toThrow(
      /Signature declined/,
    );
  });
});
