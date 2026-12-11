import { describe, expect, it } from "vitest";
import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { readPreprodClosure, type ReceiptReader } from "./campaignClosure";

const archives = import.meta.glob<Record<string, unknown[]>>("./receipts/*.json", { eager: true, import: "default" });
const protocol = resolveCampaignProtocol({ settings: settingsRefFor(getDeployment("preprod")!.settings, 0), networkId: 0 });
const read = (proof: Record<string, unknown[]>): ReceiptReader => async <T,>(path: string) => proof[path.split("?")[0]!] as T[];

describe("published Preprod receipts", () => {
  for (const [path, proof] of Object.entries(archives)) {
    const id = path.slice(-69, -5);
    it(`replays the confirmed closing spend for ${id}`, async () => {
      const receipt = await readPreprodClosure(protocol, id, read(proof));
      expect(receipt?.live.id).toBe(id);
      expect(receipt?.outputs[0]?.amount).toBe(receipt?.live.campaign.terms.reserve);
      expect(receipt?.fee).toBeGreaterThan(0n);
    });
    it("rejects missing transaction bytes and ignores mismatched campaign IDs", async () => {
      await expect(readPreprodClosure(protocol, id, read({ ...proof, "/tx_cbor": [] }))).rejects.toThrow("Missing confirmed");
      expect(await readPreprodClosure(protocol, "ab".repeat(32), read(proof))).toBeNull();
    });
  }
});
