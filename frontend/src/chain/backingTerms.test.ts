import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { expect, it } from "vitest";
import { approvalPower, offerRoles } from "./backingTerms";

const keys = ["ab", "cd", "ef", "12"].map(hex => hex.repeat(28));
const vote = { approvers: keys, quorum: 2 };

it("separates enough keys to pay from enough keys to stop payment", () => {
  const wallet = { addresses: [], keyHashes: [keys[0]!, keys[0]!, keys[1]!] };
  expect(approvalPower(vote, wallet)).toEqual({ matches: 2, canApprove: true, canBlock: false });
  expect(approvalPower({ ...vote, quorum: 3 }, wallet))
    .toEqual({ matches: 2, canApprove: false, canBlock: true });
});

it("recognizes a developer signature across stake addresses and flags a sponsor approval key separately", async () => {
  const sponsor = serializeAddressObj(pubKeyAddress(keys[0]!), 0);
  const developer = serializeAddressObj(pubKeyAddress(keys[0]!, keys[1]!), 0);
  expect(await offerRoles({ sponsor, developer, approvers: keys.slice(1) }))
    .toEqual({ sharedPaymentKey: true, sponsorApproves: false });
  const otherDeveloper = serializeAddressObj(pubKeyAddress(keys[1]!), 0);
  expect(await offerRoles({ sponsor, developer: otherDeveloper, approvers: [keys[0]!] }))
    .toEqual({ sharedPaymentKey: false, sponsorApproves: true });
});
