import type { CosignNetwork, CosignWallet, StrictCosignReview } from "cardao-build-off-chain";
import { loadMeshCore, loadOffChainLibrary } from "../../lib/offchain";
import type { ConnectedWalletSession } from "../../wallet/cip30";

const EVEN_HEX_RE = /^[0-9a-f]+$/i;

/** Keep verified witnesses in the current tab before another provider call can fail.
 * A saved copy must still be reviewed on the live chain before it can be sent. */
export async function signForExchange(
  review: Pick<StrictCosignReview, "signWith">, network: CosignNetwork,
  sign: Parameters<StrictCosignReview["signWith"]>[0], remember: (json: string) => void,
) {
  const lib = await loadOffChainLibrary();
  const signed = await review.signWith(sign);
  remember(lib.encodeCosignEnvelope({ v: 1, network, cbor: signed.cbor }));
  return signed;
}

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

/** Read the complete CIP-30 inventory again for every approval. */
export async function readCosignWallet(session: ConnectedWalletSession): Promise<CosignWallet> {
  const api = session.api;
  const collateral = api.getCollateral?.bind(api) ?? api.experimental?.getCollateral?.bind(api.experimental);
  if (!api.getUsedAddresses || !api.getUnusedAddresses || !collateral) {
    throw new Error("Your wallet must report its used and unused addresses, unspent inputs and collateral.");
  }
  const [mesh, change, used, unused, unspent, pledged] = await Promise.all([
    loadMeshCore(), api.getChangeAddress(), api.getUsedAddresses(), api.getUnusedAddresses(), api.getUtxos(), collateral(),
  ]);
  if (change.toLowerCase() !== session.rawChangeAddressHex.toLowerCase()) throw new Error("Your wallet account changed. Connect it again.");
  const utxos = [...(unspent ?? []), ...(pledged ?? [])].map(cbor =>
    mesh.core.fromTxUnspentOutput(mesh.core.TransactionUnspentOutput.fromCbor(mesh.core.HexBlob(cbor))));
  const addresses = [change, ...used, ...unused].map(raw => mesh.core.Address.fromBytes(mesh.core.HexBlob(raw)).toBech32());
  const keys = [...addresses, ...utxos.map(u => u.output.address)].map(address => {
    const key = mesh.deserializeAddress(address).pubKeyHash;
    if (!/^[0-9a-f]{56}$/i.test(key)) throw new Error("Your wallet returned an address without a payment key.");
    return key.toLowerCase();
  });
  return { paymentKeys: [...new Set(keys)], inputs: utxos.map(u => u.input) };
}
