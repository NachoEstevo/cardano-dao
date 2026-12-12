import { core, deserializeAddress } from "@meshsdk/core";
import {
  getDeployment, readLaunchReceipt, resolveCampaignProtocol, settingsRefFor, type LaunchRecord,
} from "cardao-build-off-chain";
import { expect, it } from "vitest";
import { readPreprodClosure } from "./campaignClosure";
import { receiptSource } from "./receiptSource";

const protocol = resolveCampaignProtocol({ settings: settingsRefFor(getDeployment("preprod")!.settings, 0), networkId: 0 });
const archives = receiptSource("campaign", protocol.policyId);

it.each(archives.ids)("verifies the required launch roles offline for closed campaign %s", async id => {
  const read = await archives.reader(id, async () => { throw new Error("Expected archived evidence."); });
  const closure = await readPreprodClosure(protocol, id, read);
  if (!closure) throw new Error("Missing archived closure.");
  const launch = await readLaunchReceipt(protocol, closure.live, read);

  const records = await read<LaunchRecord>("/tx_cbor", { _tx_hashes: [closure.created] });
  const opening = records.find(tx => tx.tx_hash === closure.created)!;
  const body = core.Transaction.fromCbor(core.TxCBOR(opening.cbor)).body().toCore();
  const required = new Set(body.requiredExtraSignatures);
  const { sponsor, developer, approvers } = closure.live.campaign.terms;
  const sponsorKey = deserializeAddress(sponsor).pubKeyHash;
  const developerKey = deserializeAddress(developer).pubKeyHash;
  expect(required).toContain(sponsorKey);
  expect(launch).toEqual({
    id, opened: closure.created, sponsorKey, developerKey, required: [...required], fee: body.fee,
    developerSigned: required.has(developerKey),
    reviewersSigned: approvers.filter(key => required.has(key)),
  });
});
