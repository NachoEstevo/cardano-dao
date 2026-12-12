import { memberProof } from "./member-proof.mts";
import { getDeployment, readTreasuryReceipt, resolveTreasuryProtocol, settingsRefFor } from "../dist/index.js";

const id = process.argv[2] ?? "";
const record = getDeployment("preprod")!;
const protocol = resolveTreasuryProtocol(settingsRefFor(record.settings, 0));
const proof = memberProof("treasury", protocol.policyId, id);
const receipt = await readTreasuryReceipt(protocol, id, proof.read);
if (!receipt) throw new Error("Treasury has not settled or is unknown.");
await proof.save();
console.log(receipt.settled, receipt.events.length, "signed transactions", receipt.payouts);
