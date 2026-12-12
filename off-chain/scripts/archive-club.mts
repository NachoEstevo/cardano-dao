import { memberProof } from "./member-proof.mts";
import {
  getDeployment, readClubReceipt, resolveCampaignProtocol, resolveClubProtocol, settingsRefFor,
} from "../dist/index.js";

const id = process.argv[2] ?? "";
if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a public Preprod club ID.");
const record = getDeployment("preprod")!;
const protocol = resolveClubProtocol(resolveCampaignProtocol({
  settings: settingsRefFor(record.settings, 0), networkId: 0,
}));
const proof = memberProof("club", protocol.policyId, id);
const receipt = await readClubReceipt(protocol, id, proof.read);
if (!receipt) throw new Error("Club has not settled or is unknown.");
await proof.save();
console.log(receipt.settled, receipt.decision);
