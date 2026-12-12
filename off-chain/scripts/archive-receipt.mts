import { mkdir, writeFile } from "node:fs/promises";
import { getDeployment, readLaunchReceipt, resolveCampaignProtocol, settingsRefFor, type LaunchRecord } from "../dist/index.js";
import { fetchReceiptRows, readPreprodClosure, type ReceiptReader } from "../../frontend/src/chain/campaignClosure.ts";

const id = process.argv[2] ?? "";
if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a Preprod campaign ID.");
const record = getDeployment("preprod")!;
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(record.settings, 0), networkId: 0 });
if (protocol.scriptHash !== record.scriptHash) throw new Error("Unexpected deployment.");
const proof: Record<string, unknown[]> = {};
const collect: ReceiptReader = async <T,>(path: string, body?: Record<string, unknown>) => {
  const rows = await fetchReceiptRows<T>("https://preprod.koios.rest/api/v1", path, body);
  const resource = path.split("?")[0]!;
  // Several milestone payments can require separate lookups of earlier transaction bodies.
  (proof[resource] ??= []).push(...rows);
  return rows;
};
const receipt = await readPreprodClosure(protocol, id, collect);
if (!receipt) throw new Error("Campaign is still open or unknown.");
// A refund without contributions already includes the opening as its spent output.
if (!(proof["/tx_cbor"] as LaunchRecord[]).some(tx => tx.tx_hash === receipt.created)) {
  await collect<LaunchRecord>("/tx_cbor", { _tx_hashes: [receipt.created] });
}
// Replay the captured rows so both proofs share a single mint history.
await readLaunchReceipt(protocol, receipt.live, async <T,>(path: string) => proof[path.split("?")[0]!] as T[]);
const dir = new URL("../../frontend/src/chain/receipts/", import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL(`${protocol.policyId}-${id}.json`, dir), JSON.stringify(proof, null, 2) + "\n");
console.log(receipt.closed, receipt.outputs.map(o => `${o.role}: ${o.amount} lovelace`).join(", "));
