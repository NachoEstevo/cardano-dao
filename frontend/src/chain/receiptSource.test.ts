import { getDeployment, resolveCampaignProtocol, settingsRefFor } from "cardao-build-off-chain";
import { expect, it, vi } from "vitest";
import { correctedProject } from "./history";
import { campaignLaunchReceipt, campaignReceipt, receiptSource } from "./receiptSource";

const protocol = resolveCampaignProtocol({
  settings: settingsRefFor(getDeployment("preprod")!.settings, 0), networkId: 0,
});
const offline = async (): Promise<never> => { throw new Error("No public index"); };

it("proves the joint launch and a later payment with fresh backer approvals offline", async () => {
  const { closure, readLaunch } = await campaignReceipt(protocol, "e714c41bd7c33788d66633c3ba082d0c3f929aafee0cb85728f19dbdede1981d", offline);
  if (!closure || !readLaunch) throw new Error("Missing joint launch example");
  const proof = await readLaunch();
  expect(proof.opened).toBe("99eacd722e98bc55125fd82eb9a91c7dddd2aae5ff7da13083dfb16f68c8d810");
  expect(proof.developerSigned).toBe(true);
  expect(proof.reviewersSigned).toEqual(closure.live.campaign.terms.approvers);
  expect(proof.required).toHaveLength(4);
  expect(closure.closed).toBe("f4f41d65d3c5f75ec0a5d58b238eed35ce0b523a6a50b17b9192aeec9f7bcd72");
  expect(closure.payments).toMatchObject([
    { txHash: closure.closed, verifiedApprovers: 2, developer: 98_000_000n, protocolFee: 2_000_000n },
  ]);
  expect(closure.outputs[0]).toMatchObject({ amount: 4_551_400n, address: closure.live.campaign.terms.sponsor });
});

it("keeps opening verification available from a closed campaign without an indexer", async () => {
  const read = vi.fn(offline);
  const { closure, archived, readLaunch } = await campaignReceipt(protocol, correctedProject, read);
  expect(archived).toBe(true);
  expect(closure?.action).toBe("refund");
  expect(await readLaunch?.()).toMatchObject({
    id: correctedProject, opened: closure?.created, developerSigned: false,
  });
  expect(read).not.toHaveBeenCalled();
});

it("checks the displayed terms against the opening and keeps the closing receipt usable on failure", async () => {
  const { closure } = await campaignReceipt(protocol, correctedProject, offline);
  if (!closure) throw new Error("Missing example campaign");
  const { live } = closure;
  const rows = await receiptSource("campaign", protocol.policyId).reader(live.id, offline);
  const requests: string[] = [];
  const proof = await campaignLaunchReceipt(protocol, live, (path, body) => {
    requests.push(path);
    return rows(path, body);
  });
  expect(requests).toEqual([`/asset_history?_asset_policy=${protocol.policyId}&_asset_name=${live.id}`, "/tx_cbor"]);
  expect(proof.opened).toBe(closure.created);
  const altered = structuredClone(live);
  altered.campaign.terms.brief += " extra work";
  await expect(campaignLaunchReceipt(protocol, altered, rows)).rejects.toThrow(/snapshot/i);
  await expect(campaignLaunchReceipt(protocol, live, offline)).rejects.toThrow("No public index");
  expect(closure.reason).toContain("early refund");
});
