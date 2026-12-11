import type { SlotConfig, UTxO } from "@meshsdk/core";
import type {
  CampaignProtocol,
  CosignInspection,
  CosignNetwork,
  LiveCampaign,
} from "cardao-build-off-chain";

import type { ProviderPlan } from "../../chain/config";
import { fetchLiveCampaigns } from "../../chain/protocol";
import { createMeshProvider } from "../../chain/provider";
import { loadMeshCore, loadOffChainLibrary } from "../../lib/offchain";
import { resolveCosignNetwork } from "../campaign/campaignViewModel";

const EVEN_HEX_RE = /^[0-9a-f]+$/i;
const HASH28_RE = /^[0-9a-f]{56}$/i;

export type ParsedCosignInput =
  | {
      readonly ok: true;
      readonly cbor: string;
      readonly source: "envelope" | "fragment" | "cbor";
      readonly envelopeNetwork: CosignNetwork | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface SecurityCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: "pass" | "fail" | "warn";
  readonly detail: string;
}

export interface CosignResolutionResult {
  readonly cbor: string;
  readonly envelopeNetwork: CosignNetwork | null;
  readonly matchedCampaign: LiveCampaign | null;
  readonly knownUtxos: readonly UTxO[];
  readonly inspection: CosignInspection | null;
  readonly blockingError: string | null;
  /** True when any tx input or collateral matches any connected wallet payment key, UTxO, or collateral outpoint. */
  readonly walletOwnsSpentInputs?: boolean;
  /** Human-readable descriptions of any matched wallet inputs or collateral outpoints. */
  readonly walletOwnedSpentRefs?: readonly string[];
}

/**
 * Parse a pasted JSON envelope (`{ v: 1, network, cbor }`), a `#cosign=<base64url>`
 * fragment or full URL containing it, or raw transaction CBOR hex.
 */
export async function parseCosignInput(raw: string): Promise<ParsedCosignInput> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a JSON cosign envelope, a #cosign= link, or raw CBOR hex." };
  }

  const offchain = await loadOffChainLibrary();

  // Case 1: Full URL or hash fragment carrying `#cosign=<base64url>` or `cosign=<base64url>`.
  const hashIdx = trimmed.toLowerCase().indexOf("#cosign=");
  if (hashIdx >= 0 || trimmed.toLowerCase().startsWith("cosign=")) {
    const fragment = hashIdx >= 0 ? trimmed.slice(hashIdx) : `#${trimmed}`;
    try {
      const cbor = offchain.decodeCosignFragment(fragment);
      return { ok: true, cbor, source: "fragment", envelopeNetwork: null };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Invalid #cosign= link payload.",
      };
    }
  }

  // Case 2: JSON envelope `{ v: 1, network, cbor }`.
  if (trimmed.startsWith("{")) {
    try {
      const env = offchain.decodeCosignEnvelope(trimmed);
      return { ok: true, cbor: env.cbor, source: "envelope", envelopeNetwork: env.network };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Invalid JSON cosign envelope.",
      };
    }
  }

  // Case 3: Raw CBOR hex.
  const compact = trimmed.replace(/\s+/g, "").toLowerCase();
  if (compact.length % 2 !== 0 || !EVEN_HEX_RE.test(compact)) {
    return {
      ok: false,
      error: "Input is not valid JSON, a #cosign= fragment, or even-length CBOR hex.",
    };
  }
  if (compact.length / 2 > offchain.MAX_COSIGN_TX_BYTES) {
    return {
      ok: false,
      error: `CBOR payload (${compact.length / 2} bytes) exceeds maximum transaction size.`,
    };
  }
  return { ok: true, cbor: compact, source: "cbor", envelopeNetwork: null };
}

/**
 * Decode spent input and collateral OutRefs directly from raw CBOR without
 * trusting any external metadata.
 */
async function extractInputRefsFromCbor(cbor: string): Promise<{
  readonly inputs: readonly { txHash: string; outputIndex: number }[];
  readonly collateral: readonly { txHash: string; outputIndex: number }[];
}> {
  const { core } = await loadMeshCore();
  const tx = core.Transaction.fromCbor(core.TxCBOR(cbor));
  const body = tx.body();
  const inputs = body.inputs().values().map((inp) => ({
    txHash: inp.transactionId().toString().toLowerCase(),
    outputIndex: Number(inp.index()),
  }));
  const collateral = (body.collateral()?.values() ?? []).map((inp) => ({
    txHash: inp.transactionId().toString().toLowerCase(),
    outputIndex: Number(inp.index()),
  }));
  return { inputs, collateral };
}

/**
 * Cross-check every raw-CBOR spending input and collateral input against ALL
 * connected wallet payment keys (multi-address HD wallets), local wallet UTxO
 * outpoints, and local wallet collateral outpoints.
 */
async function findWalletOwnedSpentRefs(params: {
  readonly refs: {
    readonly inputs: readonly { txHash: string; outputIndex: number }[];
    readonly collateral: readonly { txHash: string; outputIndex: number }[];
  };
  readonly campaignOutpoint: string;
  readonly knownUtxos: readonly UTxO[];
  readonly walletKeyHashes: readonly string[];
  readonly walletUtxoOutpoints: readonly string[];
  readonly walletCollateralOutpoints: readonly string[];
}): Promise<string[]> {
  const keyHashSet = new Set(
    params.walletKeyHashes
      .map((h) => h.trim().toLowerCase())
      .filter((h) => HASH28_RE.test(h)),
  );
  const walletUtxoSet = new Set(
    params.walletUtxoOutpoints.map((r) => r.trim().toLowerCase()).filter(Boolean),
  );
  const walletCollateralSet = new Set(
    params.walletCollateralOutpoints.map((r) => r.trim().toLowerCase()).filter(Boolean),
  );

  if (keyHashSet.size === 0 && walletUtxoSet.size === 0 && walletCollateralSet.size === 0) {
    return [];
  }

  const { deserializeAddress } = await loadMeshCore();
  const utxoByRef = new Map<string, UTxO>();
  for (const u of params.knownUtxos) {
    utxoByRef.set(`${u.input.txHash.toLowerCase()}#${u.input.outputIndex}`, u);
  }

  const matched: string[] = [];
  const checkList = (
    list: readonly { txHash: string; outputIndex: number }[],
    kind: "input" | "collateral",
  ) => {
    for (const item of list) {
      const ref = `${item.txHash}#${item.outputIndex}`;
      if (ref === params.campaignOutpoint) continue;

      if (walletCollateralSet.has(ref)) {
        matched.push(`${kind} ${ref} (matches wallet collateral UTxO)`);
        continue;
      }
      if (walletUtxoSet.has(ref)) {
        matched.push(`${kind} ${ref} (matches wallet UTxO)`);
        continue;
      }

      const resolved = utxoByRef.get(ref);
      if (resolved && keyHashSet.size > 0) {
        try {
          const parsed = deserializeAddress(resolved.output.address);
          const hash = parsed.pubKeyHash?.toLowerCase();
          if (hash && keyHashSet.has(hash)) {
            matched.push(`${kind} ${ref} (controlled by wallet key ${hash.slice(0, 10)}...)`);
          }
        } catch {
          // Non-key or unparseable address; off-chain inspector handles address validation.
        }
      }
    }
  };

  checkList(params.refs.inputs, "input");
  checkList(params.refs.collateral, "collateral");
  return matched;
}

/**
 * Independently verify raw cosign CBOR against live on-chain campaign state
 * using `cardao-build-off-chain`'s `inspectCosignTx`, plus multi-address and
 * collateral isolation checks across all connected wallet keys and outpoints.
 */
export async function resolveAndInspectCosignTx(params: {
  readonly cbor: string;
  readonly envelopeNetwork: CosignNetwork | null;
  readonly protocol: CampaignProtocol;
  readonly providerPlan: ProviderPlan;
  readonly approverKeyHash?: string;
  /** All payment key hashes controlled by the connected wallet (used + unused + change). */
  readonly approverKeyHashes?: readonly string[];
  /** All wallet UTxO outpoints (`txHash#outputIndex`) from CIP-30 `getUtxos()`. */
  readonly walletUtxoOutpoints?: readonly string[];
  /** All wallet collateral outpoints (`txHash#outputIndex`) from CIP-30 `getCollateral()`. */
  readonly walletCollateralOutpoints?: readonly string[];
  readonly nowMs?: number;
  readonly slotConfig?: SlotConfig;
  /** Optional overrides for deterministic offline unit tests. */
  readonly liveCampaignOverride?: LiveCampaign;
  readonly knownUtxosOverride?: readonly UTxO[];
}): Promise<CosignResolutionResult> {
  const { cbor, envelopeNetwork, protocol, providerPlan, approverKeyHash } = params;
  const now = params.nowMs ?? Date.now();
  const cosignNet = resolveCosignNetwork(providerPlan.network, providerPlan.kind === "devnet");

  try {
    const [offchain, refs] = await Promise.all([
      loadOffChainLibrary(),
      extractInputRefsFromCbor(cbor),
    ]);

    let matchedCampaign: LiveCampaign | null = params.liveCampaignOverride ?? null;
    let knownUtxos: UTxO[] = params.knownUtxosOverride ? [...params.knownUtxosOverride] : [];

    if (matchedCampaign === null) {
      const liveList = await fetchLiveCampaigns(providerPlan, protocol);
      const spentKeys = new Set(refs.inputs.map((r) => `${r.txHash}#${r.outputIndex}`));
      matchedCampaign =
        liveList.find((live) =>
          spentKeys.has(
            `${live.utxo.input.txHash.toLowerCase()}#${live.utxo.input.outputIndex}`,
          ),
        ) ?? null;

      if (matchedCampaign === null) {
        return {
          cbor,
          envelopeNetwork,
          matchedCampaign: null,
          knownUtxos: [],
          inspection: null,
          blockingError:
            "No live on-chain campaign at the configured protocol address matches an input spent by this transaction. The campaign may have already been updated or closed, or this transaction belongs to a different deployment.",
        };
      }
    }

    const campaignKey = `${matchedCampaign.utxo.input.txHash.toLowerCase()}#${matchedCampaign.utxo.input.outputIndex}`;

    // Resolve non-campaign inputs & collateral via provider when not pre-supplied
    // so `inspectCosignTx` and our wallet checks can verify key-only inputs and ownership.
    if (params.knownUtxosOverride === undefined) {
      const otherRefs = [...refs.inputs, ...refs.collateral].filter(
        (r) => `${r.txHash}#${r.outputIndex}` !== campaignKey,
      );
      const uniqueTxHashes = Array.from(new Set(otherRefs.map((r) => r.txHash)));
      if (uniqueTxHashes.length > 0) {
        try {
          const provider = await createMeshProvider(providerPlan);
          const fetchedLists = await Promise.all(
            uniqueTxHashes.map((hash) => provider.fetchUTxOs(hash).catch(() => [] as UTxO[])),
          );
          const needed = new Set(otherRefs.map((r) => `${r.txHash}#${r.outputIndex}`));
          knownUtxos = fetchedLists
            .flat()
            .filter((u) => needed.has(`${u.input.txHash.toLowerCase()}#${u.input.outputIndex}`));
        } catch {
          // If provider cannot resolve payer UTxOs, inspectCosignTx itself will flag unresolved inputs.
        }
      }
    }

    const allWalletKeys = Array.from(
      new Set([
        ...(approverKeyHash ? [approverKeyHash.toLowerCase()] : []),
        ...(params.approverKeyHashes ?? []).map((h) => h.toLowerCase()),
      ]),
    );

    // Choose whichever wallet key hash matches the campaign's approvers for off-chain's single-key check.
    const campaignApprovers = new Set(
      matchedCampaign.campaign.terms.approvers.map((h) => h.toLowerCase()),
    );
    const effectiveApproverKeyHash =
      allWalletKeys.find((h) => campaignApprovers.has(h)) ?? approverKeyHash;

    const inspection = await offchain.inspectCosignTx({
      cbor,
      campaignAddress: protocol.address,
      policyId: protocol.policyId,
      tokenName: matchedCampaign.id,
      liveCampaignUtxo: matchedCampaign.utxo,
      network: cosignNet,
      slotConfig: params.slotConfig,
      now,
      knownUtxos,
      approverKeyHash: effectiveApproverKeyHash,
      allowApproverAsPayer: false,
    });

    const walletOwnedSpentRefs = await findWalletOwnedSpentRefs({
      refs,
      campaignOutpoint: campaignKey,
      knownUtxos,
      walletKeyHashes: allWalletKeys,
      walletUtxoOutpoints: params.walletUtxoOutpoints ?? [],
      walletCollateralOutpoints: params.walletCollateralOutpoints ?? [],
    });

    const walletOwnsSpentInputs =
      inspection.spendsApproverInputs || walletOwnedSpentRefs.length > 0;

    return {
      cbor,
      envelopeNetwork,
      matchedCampaign,
      knownUtxos,
      inspection,
      blockingError: null,
      walletOwnsSpentInputs,
      walletOwnedSpentRefs,
    };
  } catch (err) {
    return {
      cbor,
      envelopeNetwork,
      matchedCampaign: null,
      knownUtxos: [],
      inspection: null,
      blockingError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Derive an explicit pass/fail security checklist from `inspectCosignTx` output
 * and full wallet multi-address / collateral ownership checks.
 */
export function buildSecurityChecklist(
  inspection: CosignInspection,
  approverKeyHash?: string | null,
  walletCheck?: {
    readonly walletOwnsSpentInputs?: boolean;
    readonly walletOwnedSpentRefs?: readonly string[];
    readonly checkedKeyCount?: number;
  },
): readonly SecurityCheckItem[] {
  const matchIssues = (re: RegExp) => inspection.issues.filter((msg) => re.test(msg));

  const isValidIssues = matchIssues(/is_valid\s*=\s*false|collateral-drain/i);
  const sigCborIssues = matchIssues(
    /malformed transaction cbor|duplicate|ed25519|signature|witness|invalid witness/i,
  );
  const utxoIssues = matchIssues(
    /campaign input|live campaign|token|non-key|unresolved|unexpected stake|certificate|voting|governance|treasury|parameter update|guard|network_id/i,
  );
  const outputIssues = matchIssues(/output \d|payout|protocol fee|reserve|refund/i);
  const datumMintIssues = matchIssues(/datum|mint|burn|evidence|redeemer|transition|continuing/i);
  const validityIssues = matchIssues(/validity|expired|deadline|slot|before valid_from/i);

  const ownsSpent = Boolean(inspection.spendsApproverInputs || walletCheck?.walletOwnsSpentInputs);
  const ownedRefs = walletCheck?.walletOwnedSpentRefs ?? [];
  const hasWalletChecked = Boolean(approverKeyHash || (walletCheck?.checkedKeyCount ?? 0) > 0);

  const items: SecurityCheckItem[] = [
    {
      id: "is-valid",
      label: "Collateral safety (is_valid = true)",
      status: isValidIssues.length === 0 ? "pass" : "fail",
      detail:
        isValidIssues.length === 0
          ? "Transaction carries is_valid = true; payer collateral is not intentionally forfeited."
          : isValidIssues.join(" "),
    },
    {
      id: "signatures",
      label: "Ed25519 signatures and CBOR integrity",
      status: sigCborIssues.length === 0 ? "pass" : "fail",
      detail:
        sigCborIssues.length === 0
          ? `${inspection.verifiedSigners.length} existing vkey ${
              inspection.verifiedSigners.length === 1 ? "signature" : "signatures"
            } verified against immutable txHash.`
          : sigCborIssues.join(" "),
    },
    {
      id: "live-utxo",
      label: "Live on-chain campaign UTxO and clean body",
      status: utxoIssues.length === 0 ? "pass" : "fail",
      detail:
        utxoIssues.length === 0
          ? "Spends the exact current live campaign UTxO with no hidden withdrawals, certs, or governance actions."
          : utxoIssues.join(" "),
    },
    {
      id: "outputs",
      label: "Output positions, addresses, and exact lovelace",
      status: outputIssues.length === 0 ? "pass" : "fail",
      detail:
        outputIssues.length === 0
          ? "All spec-mandated outputs match expected addresses, positions, and exact lovelace amounts."
          : outputIssues.join(" "),
    },
    {
      id: "datum-mint",
      label: "Continuing datum and token mint/burn rules",
      status: datumMintIssues.length === 0 ? "pass" : "fail",
      detail:
        datumMintIssues.length === 0
          ? inspection.closesCampaign
            ? "Burns exactly 1 campaign token and closes the campaign cleanly."
            : "Continuing campaign output datum preserves immutable terms, positions, and appended evidence."
          : datumMintIssues.join(" "),
    },
    {
      id: "validity",
      label: "Validity window vs deadline and clock",
      status: validityIssues.length === 0 ? "pass" : "fail",
      detail:
        validityIssues.length === 0
          ? "Validity range is open and bounded before the milestone deadline."
          : validityIssues.join(" "),
    },
    {
      id: "approver-inputs",
      label: "Connected approver UTxO and collateral isolation",
      status: ownsSpent ? "fail" : hasWalletChecked ? "pass" : "warn",
      detail: ownsSpent
        ? `WARNING: This transaction spends an input or collateral belonging to your connected wallet${
            ownedRefs.length > 0 ? ` (${ownedRefs.join("; ")})` : ""
          }! Pure cosigners must not contribute UTxOs or collateral.`
        : hasWalletChecked
          ? "No inputs or collateral match any payment key, UTxO, or collateral outpoint in your connected wallet (0-ADA pure-cosigner safe)."
          : "Connect your approver wallet to confirm none of your UTxOs or collateral are spent.",
    },
  ];

  return items;
}

/**
 * Merge a CIP-30 partial witness CBOR into `baseCbor` via `mergeCosignWitness`,
 * strictly verifying that `txHash` is byte-for-byte unchanged.
 */
export async function mergeVerifiedWitness(params: {
  readonly baseCbor: string;
  readonly expectedTxHash: string;
  readonly witnessCbor: string;
  readonly knownUtxos?: readonly UTxO[];
}): Promise<string> {
  const [offchain, mesh] = await Promise.all([loadOffChainLibrary(), loadMeshCore()]);
  const mergedCbor = await offchain.mergeCosignWitness(params.baseCbor, params.witnessCbor, {
    knownUtxos: params.knownUtxos,
  });
  const mergedTxHash = mesh.resolveTxHash(mergedCbor).toLowerCase();
  if (mergedTxHash !== params.expectedTxHash.toLowerCase()) {
    throw new Error(
      `Witness merge unexpectedly altered txHash (${mergedTxHash} !== ${params.expectedTxHash}). Refusing to proceed.`,
    );
  }
  return mergedCbor;
}
