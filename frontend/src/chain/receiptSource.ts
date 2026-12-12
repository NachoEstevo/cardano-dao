import type { CampaignProtocol, LaunchRecord, LiveCampaign } from "cardao-build-off-chain";
import { loadOffChainLibrary } from "../lib/offchain";
import { fetchReceiptRows, readPreprodClosure, type ReceiptReader } from "./campaignClosure";
import type { ProviderPlan } from "./config";

type Archive = Record<string, unknown[]>;
const campaigns = import.meta.glob<Archive>("./receipts/*.json", { import: "default" });
const clubs = import.meta.glob<Archive>("./club-receipts/*.json", { import: "default" });
const treasuries = import.meta.glob<Archive>("./treasury-receipts/*.json", { import: "default" });
const ventures = import.meta.glob<Archive>("./venture-receipts/*.json", { import: "default" });

export function publicReader(plan: ProviderPlan): ReceiptReader {
  if (plan.kind === "devnet" || plan.network !== "preprod") throw new Error("Preprod receipts only.");
  const endpoint = plan.transport === "koios" ? plan.endpoint : "https://rally-cardano-preprod.vercel.app/chain";
  return (path, body) => fetchReceiptRows(endpoint, path, body);
}

/** Public, policy-scoped witnesses, verified by the same reader as a live response. */
export function receiptSource(kind: "campaign" | "club" | "treasury" | "venture", policy: string) {
  const index = { campaign: campaigns, club: clubs, treasury: treasuries, venture: ventures }[kind];
  const folder = kind === "campaign" ? "./receipts/" : `./${kind}-receipts/`;
  const prefix = folder + policy + "-";
  const ids = Object.keys(index).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length, -5));
  const archived = (id: string) => Boolean(index[prefix + id + ".json"]);
  const reader = async (id: string, fallback: ReceiptReader): Promise<ReceiptReader> => {
    const load = index[prefix + id + ".json"];
    if (!load) return fallback;
    const data = await load();
    return async <T,>(path: string) => {
      const rows = data[path.split("?")[0]!];
      if (!Array.isArray(rows)) throw new Error("Incomplete archived receipt.");
      return rows as T[];
    };
  };
  return { ids, archived, reader };
}

export async function campaignLaunchReceipt(
  protocol: CampaignProtocol, live: LiveCampaign, read: ReceiptReader,
) {
  const { readLaunchReceipt } = await loadOffChainLibrary();
  return readLaunchReceipt(protocol, live, read);
}

export async function campaignReceipt(
  protocol: CampaignProtocol, id: string, fallback: ReceiptReader,
) {
  const source = receiptSource("campaign", protocol.policyId);
  const archived = source.archived(id);
  const read = await source.reader(id, fallback);
  // Reuse the exact mint history and any opening bytes already read for the
  // close. A history listing never needs to fetch additional launch data.
  const history = new Map<string, unknown[]>();
  let records: LaunchRecord[] = [];
  const closure = await readPreprodClosure(protocol, id, async <T,>(path: string, body?: Record<string, unknown>) => {
    const rows = await read<T>(path, body);
    if (path.startsWith("/asset_history?")) history.set(path, rows);
    if (path === "/tx_cbor") records = records.concat(rows as LaunchRecord[]);
    return rows;
  });
  if (archived && !closure) throw new Error("The archived campaign has no closing transaction.");
  const opening: ReceiptReader = async <T,>(path: string, body?: Record<string, unknown>) => {
    const events = history.get(path);
    if (events) return events as T[];
    const hashes = body?._tx_hashes;
    if (path === "/tx_cbor" && Array.isArray(hashes) && hashes.length === 1) {
      const matches = records.filter(row => row.tx_hash === hashes[0]);
      if (matches.length) return matches as T[];
    }
    return read<T>(path, body);
  };
  const readLaunch = closure ? () => campaignLaunchReceipt(protocol, closure.live, opening) : null;
  return { closure, archived, readLaunch };
}
