import { mkdir, writeFile } from "node:fs/promises";

/** Capture only the public evidence used to replay one confirmed Preprod token. */
export function memberProof(kind: "club" | "treasury", policy: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{56}$/.test(policy)) {
    throw new Error("Expected a public Preprod policy and a 32-byte ID.");
  }
  const proof: Record<string, unknown[]> = {};
  const read = async <T,>(path: string, body?: Record<string, unknown>) => {
    const resource = path.split("?")[0]!;
    if (resource !== "/asset_history" && resource !== "/tx_cbor") throw new Error("Unexpected endpoint.");
    const response = await fetch("https://preprod.koios.rest/api/v1" + path, {
      signal: AbortSignal.timeout(20_000),
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Koios returned HTTP ${response.status} for ${resource}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error("Unexpected indexer response.");
    (proof[resource] ??= []).push(...rows.map(row => resource === "/tx_cbor"
      ? { tx_hash: row.tx_hash, block_hash: row.block_hash, cbor: row.cbor }
      : { asset_name: row.asset_name, policy_id: row.policy_id, minting_txs: row.minting_txs }));
    return rows as T[];
  };
  const save = async () => {
    const dir = new URL(`../../frontend/src/chain/${kind}-receipts/`, import.meta.url);
    await mkdir(dir, { recursive: true });
    await writeFile(new URL(`${policy}-${id}.json`, dir), JSON.stringify(proof, null, 2) + "\n");
  };
  return { read, save };
}
