import { mkdtemp, readFile, readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  core, customNetwork, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, pubKeyAddress, serializeAddressObj,
} from "@meshsdk/core";
import { expect, it } from "vitest";
import { prepareEternlDeployment } from "./prepare-eternl.mjs";
import { hasBundledBlueprint } from "../src/index.ts";

it.skipIf(!hasBundledBlueprint())("recovers the same unsigned Settings draft after the payer receives another output", async () => {
  const owner = serializeAddressObj(pubKeyAddress("ab".repeat(28)), 0);
  const directory = await mkdtemp(join(tmpdir(), "cardao-eternl-test-"));
  const funding = (id, quantity) => ({
    input: { txHash: id.repeat(32), outputIndex: 0 },
    output: { address: owner, amount: [{ unit: "lovelace", quantity }] },
  });
  const utxos = [funding("aa", "50000000"), funding("bb", "10000000")];
  const provider = {
    fetchAddressUTxOs: async () => utxos,
    fetchUTxOs: async (hash) => utxos.filter((utxo) => utxo.input.txHash === hash),
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
  };
  const network = customNetwork({ name: "devnet", magic: 42, systemStart: 1_700_000_000_000, slotLengthMs: 1000, epochLength: 432000 });
  const prepare = () => prepareEternlDeployment({
    owner, directory, provider, network, readConfirmed: async () => null,
  });
  try {
    const first = await prepare();
    expect(first).toMatchObject({ status: "unsigned", purpose: "settings", depositLovelace: "3000000" });
    const original = await readFile(first.file, "utf8");
    const transaction = core.Transaction.fromCbor(core.TxCBOR(original.trim()));
    expect(transaction.witnessSet().toCore().signatures.size).toBe(0);
    await unlink(first.file); // Simulate interruption after the draft record was written.
    utxos.push(funding("cc", "75000000"));
    expect(await prepare()).toEqual(first);
    expect(await readFile(first.file, "utf8")).toBe(original);
    expect((await readdir(directory)).sort()).toEqual(["settings.cbor", "settings.draft.json"]);
    utxos.shift();
    await expect(prepare()).rejects.toThrow("some inputs are unavailable");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
