import { afterEach, describe, expect, it, vi } from "vitest";

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { core, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import viteConfigFactory, { validateChainProxyRequest } from "../vite.config";
import { buildDemeterEndpoint, isValidDemeterKey, resolveProviderPlan } from "./chain/config";
import {
  corroborateWalletUtxosOnProvider,
  fetchAddressUtxoSummary,
  fetchChainTip,
} from "./chain/provider";
import {
  buildAndSignSimpleTx,
  connectCip30Wallet,
  discoverWallets,
  evaluateNetworkMismatch,
  verifySignedTxMatchesUnsigned,
  verifySimpleTxBeforeSign,
  verifyWalletIdentityBeforeSign,
} from "./wallet/cip30";
import { mapChainError } from "./wallet/errors";

const savedEnv = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

describe("CIP-142 network magic, AccountChange (-4), error preservation, and signing guards", () => {
  it("distinguishes Preview (magic 2) from Preprod (magic 1) despite shared networkId 0", () => {
    expect(evaluateNetworkMismatch(0, "preprod", 2).isWrongNetwork).toBe(true);
    expect(evaluateNetworkMismatch(0, "preprod", 1).isWrongNetwork).toBe(false);
    expect(evaluateNetworkMismatch(0, "preview", 1).isWrongNetwork).toBe(true);
    expect(evaluateNetworkMismatch(0, "preview", 2).isWrongNetwork).toBe(false);
  });

  it("maps CIP-30 AccountChange (-4) to a dedicated account-changed error kind", () => {
    const mapped = mapChainError({ code: -4, info: "Account changed" });
    expect(mapped.kind).toBe("account-changed");
  });

  it("preserves collateral-return warnings instead of mapping them to missing collateral", () => {
    const mapped = mapChainError(
      new Error("Collateral return output is below minimum coin; full collateral at risk."),
    );
    expect(mapped.kind).toBe("collateral-warning");
    expect(mapped.title).not.toMatch(/not set/i);
    expect(mapped.message).toMatch(/collateral return/i);
  });

  it("preserves confirmation timeout warnings without telling users to immediately re-sign", () => {
    const mapped = mapChainError({
      code: "CONFIRM_TIMEOUT",
      message: "Transaction confirmation timed out",
    });
    expect(mapped.kind).toBe("expired-transaction");
    expect(mapped.title).toMatch(/confirmation timed out/i);
    expect(mapped.action).toMatch(/check the transaction hash/i);
    expect(mapped.action).not.toMatch(/sign again immediately/i);
  });

  it("refuses to build a Preprod tx if the wallet reports Preview network magic (2)", async () => {
    const api = {
      getNetworkId: vi.fn().mockResolvedValue(0),
      getChangeAddress: vi.fn().mockResolvedValue("00abcd"),
      getUtxos: vi.fn().mockResolvedValue([]),
      signTx: vi.fn(),
      experimental: {
        getNetworkMagic: vi.fn().mockResolvedValue(2),
      },
    };

    await expect(
      buildAndSignSimpleTx({
        api: api as never,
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

  it("corroborates testnet wallet UTxOs against Preprod when CIP-142 networkMagic is absent", async () => {
    const keyHash1 = "11".repeat(28);
    const keyHash2 = "22".repeat(28);
    const addr1 = serializeAddressObj(pubKeyAddress(keyHash1), 0);
    const addr2 = serializeAddressObj(pubKeyAddress(keyHash2), 0);
    const utxoCbor = core.Serialization.TransactionUnspentOutput.fromCore([
      { txId: core.Cardano.TransactionId("aa".repeat(32)), index: 0 },
      { address: core.Cardano.PaymentAddress(addr1), value: { coins: 5_000_000n } },
    ]).toCbor();
    const colCbor = core.Serialization.TransactionUnspentOutput.fromCore([
      { txId: core.Cardano.TransactionId("bb".repeat(32)), index: 1 },
      { address: core.Cardano.PaymentAddress(addr2), value: { coins: 5_000_000n } },
    ]).toCbor();

    const api = {
      getNetworkId: vi.fn().mockResolvedValue(0),
      getChangeAddress: vi.fn().mockResolvedValue(`60${keyHash1}`),
      getUsedAddresses: vi.fn().mockResolvedValue([`60${keyHash1}`]),
      getUnusedAddresses: vi.fn().mockResolvedValue([`60${keyHash2}`]),
      getUtxos: vi.fn().mockResolvedValue([utxoCbor]),
      getCollateral: vi.fn().mockResolvedValue([colCbor]),
      signTx: vi.fn(),
    };

    const plan = {
      kind: "demeter-proxy" as const,
      network: "preprod" as const,
      transport: "blockfrost" as const,
      endpoint: "http://localhost:5173/chain",
      label: "Demeter",
      detail: "test",
    };

    // Preview wallet: local UTxO returns 404 on Preprod -> flagged as wrong network!
    const previewFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ status_code: 404 }),
    }) as unknown as typeof fetch;

    const previewSession = await connectCip30Wallet({
      extension: { id: "eternl", name: "Eternl", enable: async () => api },
      expectedNetwork: "preprod",
      providerPlan: plan,
      fetchImpl: previewFetch,
    });

    expect(previewSession.isWrongNetwork).toBe(true);
    expect(previewSession.networkCorroboration).toBe("mismatch");
    expect(previewSession.networkWarningDetail).toMatch(/Preview|another testnet/i);
    // Multi-address & collateral collection works on the same session:
    expect(previewSession.paymentKeyHashes).toContain(keyHash1);
    expect(previewSession.paymentKeyHashes).toContain(keyHash2);
    expect(previewSession.addresses).toContain(addr1);
    expect(previewSession.addresses).toContain(addr2);
    expect(previewSession.utxoOutpoints).toEqual([`${"aa".repeat(32)}#0`]);
    expect(previewSession.collateralOutpoints).toEqual([`${"bb".repeat(32)}#1`]);

    // Preprod wallet: local UTxO returns 200 on Preprod -> verified ready!
    const preprodFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ hash: "aa".repeat(32), outputs: [{ output_index: 0 }] }),
    }) as unknown as typeof fetch;

    const preprodSession = await connectCip30Wallet({
      extension: { id: "eternl", name: "Eternl", enable: async () => api },
      expectedNetwork: "preprod",
      providerPlan: plan,
      fetchImpl: preprodFetch,
    });

    expect(preprodSession.isWrongNetwork).toBe(false);
    expect(preprodSession.networkCorroboration).toBe("verified");

    const unavailable = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const uncertainSession = await connectCip30Wallet({
      extension: { id: "eternl", name: "Eternl", enable: async () => api },
      expectedNetwork: "preprod",
      providerPlan: plan,
      fetchImpl: unavailable,
    });
    expect(uncertainSession.isWrongNetwork).toBe(true);
    expect(uncertainSession.networkCorroboration).toBe("unverified");

    vi.stubGlobal("fetch", unavailable);
    try {
      const identity = {
        expectedNetwork: "preprod",
        expectedChangeAddressHex: `60${keyHash1}`,
        providerPlan: plan,
      } as const;
      await expect(verifyWalletIdentityBeforeSign(api, identity))
        .rejects.toMatchObject({ code: "NETWORK_UNVERIFIED" });
      const emptySigner = { ...api, getUtxos: async () => [] };
      await expect(verifyWalletIdentityBeforeSign(emptySigner, { ...identity, allowEmptyWallet: true }))
        .resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);

  it("corroborates wallet UTxOs via Koios /utxo_info", async () => {
    const koiosPlan = {
      kind: "koios-proxy" as const,
      network: "preprod" as const,
      transport: "koios" as const,
      endpoint: "http://localhost:5173/chain",
      label: "Koios",
      detail: "test",
    };

    const missFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [],
    }) as unknown as typeof fetch;
    expect(await corroborateWalletUtxosOnProvider(koiosPlan, [`${"aa".repeat(32)}#0`], missFetch)).toBe(
      "mismatch",
    );

    const hitFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [{ tx_hash: "aa".repeat(32), tx_index: 0 }],
    }) as unknown as typeof fetch;
    expect(await corroborateWalletUtxosOnProvider(koiosPlan, [`${"aa".repeat(32)}#0`], hitFetch)).toBe(
      "verified",
    );
  });

  it("requires the provider to return the wallet's exact output index", async () => {
    const hash = "a".repeat(64);
    const endpoint = "http://localhost:5173/chain";
    const koios = {
      kind: "koios-proxy", network: "preprod", transport: "koios", endpoint, label: "Koios", detail: "test",
    } as const;
    const blockfrost = {
      kind: "blockfrost-proxy", network: "preprod", transport: "blockfrost", endpoint, label: "Blockfrost", detail: "test",
    } as const;
    const koiosWrongIndex = vi.fn().mockResolvedValue({
      ok: true, json: async () => [{ tx_hash: hash, tx_index: 1 }],
    });
    const blockfrostWrongIndex = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ hash, outputs: [{ output_index: 1 }] }),
    });
    expect(await corroborateWalletUtxosOnProvider(koios, [hash + "#0"], koiosWrongIndex)).not.toBe("verified");
    expect(await corroborateWalletUtxosOnProvider(blockfrost, [hash + "#0"], blockfrostWrongIndex)).not.toBe("verified");
  });
});

describe("Vite security headers, Demeter SSRF prevention, and config hygiene", () => {
  it("sets strict browser security headers on server and preview", async () => {
    const config = await viteConfigFactory({ command: "serve", mode: "development" });
    const serverHeaders = (config.server?.headers ?? {}) as Record<string, string>;
    const previewHeaders = (config.preview?.headers ?? {}) as Record<string, string>;

    for (const headers of [serverHeaders, previewHeaders]) {
      expect(headers["Content-Security-Policy"]).toBeTruthy();
      expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
      expect(headers["Content-Security-Policy"]).toMatch(/connect-src[^;]*https:\/\/api\.github\.com\/repos\//);
      expect(headers["X-Frame-Options"]).toBe("DENY");
      expect(headers["X-Content-Type-Options"]).toBe("nosniff");
      expect(headers["Referrer-Policy"]).toBe("no-referrer");
      expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    }
    expect(previewHeaders["Content-Security-Policy"]).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it("rejects SSRF/authority-injection Demeter keys in buildDemeterEndpoint, resolveProviderPlan, and vite.config", async () => {
    expect(isValidDemeterKey("a".repeat(64))).toBe(false);
    expect(() => buildDemeterEndpoint("preprod", "attacker.example#")).toThrow();
    expect(() => buildDemeterEndpoint("preprod", "user@evil.example")).toThrow();

    const fallbackPlan = resolveProviderPlan({
      buildConfig: {
        network: "preprod",
        devnet: false,
        indexerUrl: "",
        demeterProxy: false,
        hasClientDemeterKey: false,
      },
      runtimeDemeterKey: "attacker.example#",
      origin: "http://localhost:5173",
    });
    expect(fallbackPlan.endpoint).not.toContain("attacker.example");

    process.env.DEMETER_API_KEY = "attacker.example#";
    await expect(
      Promise.resolve().then(() => viteConfigFactory({ command: "build", mode: "production" })),
    ).rejects.toThrow(/DEMETER_API_KEY/i);

    delete process.env.DEMETER_API_KEY;
    process.env.BLOCKFROST_API_KEY = ["mainnet", "WrongNet", "0123456789abcd"].join("");
    await expect(
      Promise.resolve().then(() => viteConfigFactory({ command: "build", mode: "production" })),
    ).rejects.toThrow(/BLOCKFROST_API_KEY/i);
  });

  it("does not leak raw INDEXER_URL into client __CARDAO_CHAIN_CONFIG__", async () => {
    process.env.INDEXER_URL = "http://127.0.0.1:8080/api/v1";
    delete process.env.DEMETER_API_KEY;
    const config = await viteConfigFactory({ command: "build", mode: "production" });
    const serialized = JSON.stringify(config.define ?? {});
    expect(serialized).not.toContain("127.0.0.1:8080");
  });
});

describe("Provider timeouts, tip schema validation, stale tip detection, and pagination", () => {
  it("passes an AbortSignal, validates tip hash, and flags stale, future, or missing block times", async () => {
    const badHashFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [{ hash: "<script>alert(1)</script>", block_height: 10, abs_slot: 20 }],
    }) as unknown as typeof fetch;

    const plan = {
      kind: "koios-proxy" as const,
      network: "preprod" as const,
      transport: "koios" as const,
      endpoint: "http://localhost:5173/chain",
      label: "Koios",
      detail: "test",
    };

    await expect(fetchChainTip(plan, badHashFetch)).rejects.toThrow(/hash|tip|block/i);
    expect(badHashFetch).toHaveBeenCalledWith(
      "http://localhost:5173/chain/tip",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const staleSec = Math.floor((Date.now() - 10 * 60 * 1000) / 1000);
    const staleFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        {
          hash: "144d0572d17fb996d9f35ba0511c525489b85ed9338e3342fa98a9804a4faad7",
          epoch_no: 330,
          abs_slot: 141264530,
          block_height: 5514519,
          block_time: staleSec,
        },
      ],
    }) as unknown as typeof fetch;

    const tip = await fetchChainTip(plan, staleFetch);
    expect(tip.isStale).toBe(true);

    const futureSec = Math.floor((Date.now() + 10 * 60 * 1000) / 1000);
    const futureFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        {
          hash: "144d0572d17fb996d9f35ba0511c525489b85ed9338e3342fa98a9804a4faad7",
          epoch_no: 330,
          abs_slot: 141264530,
          block_height: 5514519,
          block_time: futureSec,
        },
      ],
    }) as unknown as typeof fetch;
    expect((await fetchChainTip(plan, futureFetch)).isStale).toBe(true);
  });

  it("paginates Blockfrost UTxOs past 100 entries and deduplicates repeated outpoints", async () => {
    const makeRow = (idx: number) => ({
      tx_hash: idx.toString(16).padStart(64, "0"),
      output_index: 0,
      amount: [{ unit: "lovelace", quantity: "2000000" }],
    });
    const page1 = Array.from({ length: 100 }, (_, i) => makeRow(i + 1));
    // Page 2 includes 1 duplicate from page 1 plus the 101st genuine UTxO.
    const page2 = [makeRow(1), makeRow(101)];

    const paginatedFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("page=1")) {
        return { ok: true, status: 200, json: async () => page1 };
      }
      if (url.includes("page=2")) {
        return { ok: true, status: 200, json: async () => page2 };
      }
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;

    const summary = await fetchAddressUtxoSummary(
      {
        kind: "demeter-proxy",
        network: "preprod",
        transport: "blockfrost",
        endpoint: "http://localhost:5173/chain",
        label: "Demeter",
        detail: "test",
      },
      "addr_test1vqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygxrcya6",
      paginatedFetch,
    );

    expect(summary.utxoCount).toBe(101);
    expect(summary.totalLovelace).toBe(202_000_000n);
    expect(paginatedFetch).toHaveBeenCalledTimes(2);
  });
});

describe("Wallet discovery fault isolation and metadata/icon sanitization", () => {
  it("isolates throwing extension getters, strips BiDi controls, and rejects unsafe icons", () => {
    const hostile: Record<string, unknown> = {
      good: {
        name: "Safe\u202EWallet\u0007" + "x".repeat(80),
        icon: "data:image/png;base64,iVBORw0KGgo=",
        apiVersion: "0.1.0\u202E",
        enable: vi.fn(),
      },
      remoteIcon: {
        name: "Tracker",
        icon: "https://tracker.example/pixel.png",
        enable: vi.fn(),
      },
      jsIcon: {
        name: "EvilJs",
        icon: "javascript:alert(1)",
        enable: vi.fn(),
      },
      svgScriptIcon: {
        name: "EvilSvg",
        icon: "data:image/svg+xml;utf8,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E",
        enable: vi.fn(),
      },
      hugeIcon: {
        name: "Huge",
        icon: "data:image/png;base64," + "A".repeat(40_000),
        enable: vi.fn(),
      },
    };
    Object.defineProperty(hostile, "throwingWallet", {
      enumerable: true,
      get() {
        throw new Error("boom from malicious extension");
      },
    });

    const found = discoverWallets(hostile);
    expect(found.length).toBe(5);
    const good = found.find((w) => w.id === "good");
    expect(good?.name).not.toContain("\u202E");
    expect(good?.name).not.toContain("\u0007");
    expect(good?.name.length).toBeLessThanOrEqual(48);
    expect(good?.icon).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(good?.apiVersion).toBe("0.1.0");

    expect(found.find((w) => w.id === "remoteIcon")?.icon).toBeUndefined();
    expect(found.find((w) => w.id === "jsIcon")?.icon).toBeUndefined();
    expect(found.find((w) => w.id === "svgScriptIcon")?.icon).toBeUndefined();
    expect(found.find((w) => w.id === "hugeIcon")?.icon).toBeUndefined();
  });
});

describe("Local CBOR pre-sign and post-sign verification (anti-blind-signing)", () => {
  const recipient = serializeAddressObj(pubKeyAddress("11".repeat(28)), 0);
  const change = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0);
  const attacker = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0);

  const makeTxCbor = (opts: {
    outputs: { address: string; coins: bigint }[];
    fee?: bigint;
    withWitness?: boolean;
  }) => {
    const signatures = new Map<core.Crypto.Ed25519PublicKeyHex, core.Crypto.Ed25519SignatureHex>();
    if (opts.withWitness) {
      signatures.set(
        core.Crypto.Ed25519PublicKeyHex("aa".repeat(32)),
        core.Crypto.Ed25519SignatureHex("bb".repeat(64)),
      );
    }
    return core.Serialization.Transaction.fromCore({
      id: core.Cardano.TransactionId("00".repeat(32)),
      body: {
        inputs: [{ txId: core.Cardano.TransactionId("cc".repeat(32)), index: 0 }],
        outputs: opts.outputs.map((o) => ({
          address: core.Cardano.PaymentAddress(o.address),
          value: { coins: o.coins },
        })),
        fee: opts.fee ?? 180_000n,
      },
      witness: { signatures },
    }).toCbor();
  };

  it("accepts exact recipient+change tx and rejects overpayments, drain outputs, or excessive fees", async () => {
    const clean = makeTxCbor({
      outputs: [
        { address: recipient, coins: 2_000_000n },
        { address: change, coins: 5_000_000n },
      ],
    });
    const verified = await verifySimpleTxBeforeSign(clean, {
      expectedNetwork: "preprod",
      recipientAddress: recipient,
      changeAddress: change,
      lovelace: 2_000_000n,
    });
    expect(verified.feeLovelace).toBe(180_000n);

    const overpaid = makeTxCbor({
      outputs: [
        { address: recipient, coins: 9_000_000n },
        { address: change, coins: 1_000_000n },
      ],
    });
    await expect(
      verifySimpleTxBeforeSign(overpaid, {
        expectedNetwork: "preprod",
        recipientAddress: recipient,
        changeAddress: change,
        lovelace: 2_000_000n,
      }),
    ).rejects.toThrow(/expected exact/i);

    const drained = makeTxCbor({
      outputs: [
        { address: recipient, coins: 2_000_000n },
        { address: attacker, coins: 50_000_000n },
      ],
    });
    await expect(
      verifySimpleTxBeforeSign(drained, {
        expectedNetwork: "preprod",
        recipientAddress: recipient,
        changeAddress: change,
        lovelace: 2_000_000n,
      }),
    ).rejects.toThrow(/unexpected third-party address/i);

    const hugeFee = makeTxCbor({
      outputs: [{ address: recipient, coins: 2_000_000n }],
      fee: 20_000_000n,
    });
    await expect(
      verifySimpleTxBeforeSign(hugeFee, {
        expectedNetwork: "preprod",
        recipientAddress: recipient,
        changeAddress: change,
        lovelace: 2_000_000n,
      }),
    ).rejects.toThrow(/unexpected transaction fee/i);
  });

  it("refuses unsigned fallback or body tampering after wallet signing", async () => {
    const unsigned = makeTxCbor({ outputs: [{ address: recipient, coins: 2_000_000n }] });
    const signedSameBody = makeTxCbor({
      outputs: [{ address: recipient, coins: 2_000_000n }],
      withWitness: true,
    });
    const signedTamperedBody = makeTxCbor({
      outputs: [{ address: attacker, coins: 2_000_000n }],
      withWitness: true,
    });

    await expect(verifySignedTxMatchesUnsigned(unsigned, undefined)).rejects.toThrow(/signed/i);
    await expect(verifySignedTxMatchesUnsigned(unsigned, unsigned)).rejects.toThrow(/signed/i);
    await expect(verifySignedTxMatchesUnsigned(unsigned, signedTamperedBody)).rejects.toThrow(
      /body does not match/i,
    );
    expect(await verifySignedTxMatchesUnsigned(unsigned, signedSameBody)).toBe(signedSameBody);
  });
});

describe("/chain proxy guard, UTxO HTTP errors, and production dist CSP", () => {
  it("keeps public history discovery to a fixed, ordered Koios page", () => {
    const url = "/chain/policy_asset_mints?_asset_policy=" + "a".repeat(56) + "&order=creation_time.desc,asset_name.asc&limit=7&offset=0";
    const req = { method: "GET", url, headers: { host: "localhost:5173" } };
    expect(validateChainProxyRequest(req, "koios-proxy").allowed).toBe(true);
    expect(validateChainProxyRequest(req, "blockfrost-proxy").allowed).toBe(false);
    for (const path of [url + "&select=*", url.replace("limit=7", "limit=20"), url + "00000", url.replace("policy=a", "policy=g")]) {
      expect(validateChainProxyRequest({ ...req, url: path }, "koios-proxy").allowed).toBe(false);
    }
  });
  it("allows Mesh block lookups only by POST on the Koios proxy", () => {
    const req = { method: "POST", url: "/chain/block_info", headers: { host: "localhost:5173" } };
    expect(validateChainProxyRequest(req, "koios-proxy").allowed).toBe(true);
    expect(validateChainProxyRequest({ ...req, method: "GET" }, "koios-proxy").allowed).toBe(false);
    expect(validateChainProxyRequest(req, "blockfrost-proxy").allowed).toBe(false);
  });

  it("forwards read-only transaction CBOR over each supported proxy", () => {
    const hash = "a".repeat(64);
    const headers = { host: "localhost:5173", "sec-fetch-site": "same-origin" };
    for (const mode of ["devnet", "blockfrost-proxy", "demeter-proxy"] as const) {
      expect(validateChainProxyRequest({ method: "GET", url: "/chain/txs/" + hash + "/cbor", headers }, mode)
        .allowed).toBe(true);
    }
    expect(validateChainProxyRequest({ method: "POST", url: "/chain/tx_cbor", headers }, "koios-proxy")
      .allowed).toBe(true);
    expect(validateChainProxyRequest({ method: "GET", url: "/chain/blocks/42", headers }, "devnet")
      .allowed).toBe(true);
    const blockCbor = { method: "GET", url: "/chain/blocks/" + hash + "/cbor/hex", headers };
    expect(validateChainProxyRequest(blockCbor, "devnet").allowed).toBe(true);
    expect(validateChainProxyRequest(blockCbor, "blockfrost-proxy").allowed).toBe(false);
    expect(validateChainProxyRequest({ ...blockCbor, method: "POST" }, "devnet").allowed).toBe(false);
  });

  it("enforces same-origin, method/path allowlists (Koios & Blockfrost), traversal rejection, and body caps", () => {
    expect(
      validateChainProxyRequest(
        { method: "GET", url: "/chain/tip", headers: { host: "localhost:5173" } },
        "koios-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        {
          method: "GET",
          url: "/chain/epoch_params?_epoch_no=330",
          headers: { host: "localhost:5173", "sec-fetch-site": "same-origin" },
        },
        "koios-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        { method: "POST", url: "/chain/address_utxos", headers: { host: "localhost:5173" } },
        "koios-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        { method: "POST", url: "/chain/tx_info", headers: { host: "localhost:5173" } },
        "koios-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        { method: "POST", url: "/chain/tx/submit", headers: { host: "localhost:5173" } },
        "koios-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        {
          method: "GET",
          url: "/chain/tip",
          headers: { host: "localhost:5173", "sec-fetch-site": "cross-site" },
        },
        "koios-proxy",
      ),
    ).toMatchObject({ allowed: false, status: 403 });
    expect(
      validateChainProxyRequest(
        {
          method: "GET",
          url: "/chain/tip",
          headers: { host: "localhost:5173", origin: "https://evil.example" },
        },
        "koios-proxy",
      ),
    ).toMatchObject({ allowed: false, status: 403 });
    expect(
      validateChainProxyRequest(
        { method: "DELETE", url: "/chain/tip", headers: { host: "localhost:5173" } },
        "koios-proxy",
      ),
    ).toMatchObject({ allowed: false, status: 405 });
    expect(
      validateChainProxyRequest(
        {
          method: "GET",
          url: "/chain/../local-cluster/api/admin",
          headers: { host: "localhost:5173" },
        },
        "devnet",
      ),
    ).toMatchObject({ allowed: false, status: 400 });
    expect(
      validateChainProxyRequest(
        {
          method: "POST",
          url: "/chain/local-cluster/api/addresses/topup",
          headers: { host: "localhost:5173" },
        },
        "devnet",
      ),
    ).toMatchObject({ allowed: false, status: 403 });
    expect(
      validateChainProxyRequest(
        {
          method: "GET",
          url: "/chain/blocks/latest",
          headers: { host: "localhost:5173" },
        },
        "blockfrost-proxy",
      ).allowed,
    ).toBe(true);
    expect(
      validateChainProxyRequest(
        {
          method: "POST",
          url: "/chain/tx/submit",
          headers: { host: "localhost:5173", "content-length": String(100_000) },
        },
        "demeter-proxy",
      ),
    ).toMatchObject({ allowed: false, status: 413 });
  });

  it("surfaces HTTP failures in fetchAddressUtxoSummary instead of returning 0 UTxOs", async () => {
    const failingFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({}),
    }) as unknown as typeof fetch;

    await expect(
      fetchAddressUtxoSummary(
        {
          kind: "koios-proxy",
          network: "preprod",
          transport: "koios",
          endpoint: "http://localhost:5173/chain",
          label: "Koios",
          detail: "test",
        },
        "addr_test1vqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygxrcya6",
        failingFetch,
      ),
    ).rejects.toThrow(/HTTP 502/);
  });

  it("injects strict CSP meta into built dist/index.html when dist exists", () => {
    const distHtml = resolve(fileURLToPath(new URL("../dist/index.html", import.meta.url)));
    if (!existsSync(distHtml)) return;
    const html = readFileSync(distHtml, "utf8");
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(html).toContain("https://api.github.com/repos/");
    expect(html).not.toMatch(/script-src[^;"]*unsafe-inline/);
  });
});
