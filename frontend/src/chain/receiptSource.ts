import type { CampaignProtocol } from "cardao-build-off-chain";
import { fetchReceiptRows, readPreprodClosure, type ReceiptReader } from "./campaignClosure";
import type { ProviderPlan } from "./config";

type Archive = Record<string, unknown[]>;
const campaigns = import.meta.glob<Archive>("./receipts/*.json", { import: "default" });
const clubs = import.meta.glob<Archive>("./club-receipts/*.json", { import: "default" });
const treasuries = import.meta.glob<Archive>("./treasury-receipts/*.json", { import: "default" });

export function publicReader(plan: ProviderPlan): ReceiptReader {
  if (plan.kind === "devnet" || plan.network !== "preprod") throw new Error("Preprod receipts only.");
  const endpoint = plan.transport === "koios" ? plan.endpoint : "https://rally-cardano-preprod.vercel.app/chain";
  return (path, body) => fetchReceiptRows(endpoint, path, body);
}

/** Public, policy-scoped witnesses, verified by the same reader as a live response. */
export function receiptSource(kind: "campaign" | "club" | "treasury", policy: string) {
  const index = { campaign: campaigns, club: clubs, treasury: treasuries }[kind];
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

export async function campaignReceipt(
  protocol: CampaignProtocol, id: string, fallback: ReceiptReader,
) {
  const source = receiptSource("campaign", protocol.policyId);
  const archived = source.archived(id);
  const closure = await readPreprodClosure(protocol, id, await source.reader(id, fallback));
  if (archived && !closure) throw new Error("The archived campaign has no closing transaction.");
  return { closure, archived };
}
