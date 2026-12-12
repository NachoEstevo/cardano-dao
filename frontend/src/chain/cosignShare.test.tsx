import {
  DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  type IFetcher, mConStr0, mConStr1, serializeData, TxBuilder,
} from "@meshsdk/core";
import * as lib from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { LaunchReview } from "../components/create/LaunchReview";
import { address, key, signWitness, wallet } from "./memberWallet.fixture";
import { launchTeam, signSponsorLaunch } from "./sponsorLaunch";

const now = Math.floor(Date.now() / 1000) * 1000;
const plan = { kind: "koios-proxy", network: "preprod", transport: "koios", endpoint: "/chain", label: "", detail: "" } as const;
const terms: lib.Terms = {
  title: "Team launch", brief: "Publish and test an export.",
  developer: address(2), sponsor: address(1), approvers: [key(3), key(4)], quorum: 2,
  fee: 200, feeTo: address(5), reserve: 6_000_000n,
  goal: 4, minimum: 1, fundingDeadline: now + 600_000,
  milestones: [{ unitPrice: 25_000_000n, deadline: now + 3_600_000 }],
};

async function fixture() {
  const { session, api, payer } = wallet(1);
  const settings = lib.settingsRefFor(lib.getDeployment("preprod")!.settings, 0);
  const team = await launchTeam("team", terms, session);
  const tx = await lib.buildCreateCampaignTx({
    payer, terms, now, provider: {} as IFetcher, network: "preprod", launchSigners: "team",
    protocol: lib.resolveCampaignProtocol({ settings, networkId: 0 }),
    builder: new TxBuilder({ network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS,
      costModels: [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST] }),
    referenceScriptUtxo: null,
    settingsUtxo: {
      input: { txHash: "ae".repeat(32), outputIndex: 0 },
      output: {
        address: settings.address, amount: [
          { unit: "lovelace", quantity: "3000000" },
          { unit: settings.policyId + settings.tokenName, quantity: "1" },
        ],
        plutusData: serializeData(mConStr0([
          lib.protocolSettingsData({ open: true, fee: terms.fee, feeTo: terms.feeTo, minQuorum: 2, maxContributors: 7 }),
          mConStr1([]), mConStr1([]),
        ])),
      },
    },
  });
  api.signTx.mockImplementation((cbor: string) => Promise.resolve(signWitness(1, cbor)));
  return { api, review: { ...team, session, tx, plan } };
}

it("quotes the reserve and fee before a partial signature and shares only the same mint", async () => {
  const { review, api } = await fixture();
  const props = { review, busy: false, onSign: vi.fn(), onDismiss: vi.fn() };
  const quote = renderToStaticMarkup(<LaunchReview {...props} bundle={null} />);
  expect(quote).toContain("Sign and prepare invitation");
  expect(quote).toContain("Total if confirmed");
  expect(quote).toContain("6 tADA");
  expect(api.signTx).not.toHaveBeenCalled();
  const bundle = await signSponsorLaunch(review, () => true);
  expect(api.signTx).toHaveBeenCalledWith(review.tx.cbor, true);
  expect(bundle.txHash).toBe(review.tx.txHash);
  expect(bundle.signedApprovers).toEqual([key(1)]);
  expect(bundle.missingApprovers.sort()).toEqual([key(2), key(3), key(4)].sort());
  const { network, cbor } = lib.decodeCosignEnvelope(bundle.envelopeJson);
  expect(network).toBe("preprod");
  expect(lib.isLaunchRequest(cbor)).toBe(true);
  expect(cbor).toBe(review.tx.built.partialTx);
  const signed = renderToStaticMarkup(<LaunchReview {...props} bundle={bundle} />);
  expect(signed).toContain("3 signatures to go");
  expect(signed).toContain("Download file");
  expect(signed).not.toContain("Sign and prepare invitation");
}, 20_000);

it("distinguishes overlapping roles and avoids circular or misaddressed invitations", async () => {
  const { session } = wallet(1);
  const same = { ...terms, developer: terms.sponsor };
  await expect(launchTeam("developer", same, session)).rejects.toThrow("already signs");
  const team = await launchTeam("team", same, session);
  expect(team.roles.get(key(1))).toBe("Sponsor / Developer");
  expect(team.keys).toHaveLength(3);
  await expect(launchTeam("team", terms, wallet(2).session)).rejects.toThrow("connected wallet");
  await expect(launchTeam("team", { ...terms, title: "A\u202eB" }, session)).rejects.toThrow("readable");
});

it("blocks a stale review or spent seed before signing, and an account change during signing", async () => {
  const { review, api } = await fixture();
  await expect(signSponsorLaunch(review, () => false)).rejects.toThrow("changed");
  api.getUtxos.mockResolvedValueOnce([]);
  await expect(signSponsorLaunch(review, () => true)).rejects.toThrow("no longer available");
  expect(api.signTx).not.toHaveBeenCalled();
  api.signTx.mockImplementationOnce(async (cbor: string) => {
    api.getChangeAddress.mockResolvedValue("60" + key(4));
    return signWitness(1, cbor);
  });
  await expect(signSponsorLaunch(review, () => true)).rejects.toThrow("account changed");
  expect(api.signTx).toHaveBeenCalledTimes(1);
}, 20_000);

it("requires a sponsor witness even if a different launch signer answered", async () => {
  const { review, api } = await fixture();
  api.signTx.mockResolvedValueOnce(signWitness(2, review.tx.cbor));
  await expect(signSponsorLaunch(review, () => true)).rejects.toThrow("fee payer");
}, 20_000);
