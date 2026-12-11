import { type IFetcher, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { confirmCampaignTransaction } from "./cosign-chain.js";

const hash = "01".repeat(32);
const block = "02".repeat(32);

describe("campaign transaction receipts", () => {
  it.each([true, false, undefined])("requires a public receipt with successful script execution (%s)", async validContract => {
    const provider = { fetchTxInfo: async () => ({ hash, block, validContract }) } as unknown as IFetcher;
    const confirmation = confirmCampaignTransaction(hash, provider);
    if (validContract === true) await expect(confirmation).resolves.toBeUndefined();
    else if (validContract === false) await expect(confirmation).rejects.toMatchObject({ code: "SCRIPT_FAILED" });
    else await expect(confirmation).rejects.toThrow(/has not confirmed/);
  });

  it("requires a verifiable block and matching transaction ID", async () => {
    for (const receipt of [{ hash, block: "pending" }, { hash: block, block }]) {
      const provider = { fetchTxInfo: async () => ({ ...receipt, validContract: true }) } as unknown as IFetcher;
      await expect(confirmCampaignTransaction(hash, provider)).rejects.toThrow(/has not confirmed/);
    }
  });

  it.each([true, false, undefined])("reads the installed Yaci Store receipt field (%s)", async invalid => {
    const provider = Object.assign(Object.create(YaciProvider.prototype), {
      awaitTransactionConfirmation: async () => true,
      get: async () => ({ hash, block_height: 0, invalid }),
    });
    const confirmation = confirmCampaignTransaction(hash, provider);
    if (invalid === false) await expect(confirmation).resolves.toBeUndefined();
    else if (invalid === true) await expect(confirmation).rejects.toMatchObject({ code: "SCRIPT_FAILED" });
    else await expect(confirmation).rejects.toThrow(/has not confirmed/);
  });
});
