import { encodeCampaignDatum, MAX_CONTRIBUTORS_CAP, validateTerms } from "./campaign.js";
import { parseAddress } from "./datum.js";
import { assertLaunchDeployment } from "./launch.js";
import { type CampaignProtocol, type LiveCampaign, parseLiveCampaign } from "./protocol.js";
import { mintHistory, type Read, verifyOpening, verifyStateTransaction } from "./state-receipt.js";

export type { StateRecord as LaunchRecord } from "./state-receipt.js";
export type LaunchReceipt = {
  id: string;
  opened: string;
  sponsorKey: string;
  developerKey: string;
  developerSigned: boolean;
  reviewersSigned: string[];
  required: string[];
  fee: bigint;
};

/** Authenticate the signed opening terms of a live or historical output.
 * The indexer attests to inclusion and script execution, including the
 * Settings in force at creation. This does not replay subsequent spends. */
export async function readLaunchReceipt(
  protocol: CampaignProtocol, live: LiveCampaign, read: Read,
): Promise<LaunchReceipt> {
  assertLaunchDeployment(protocol, "preprod");
  const { id, unit, utxo } = live;
  const snapshot = parseLiveCampaign(utxo, protocol);
  const { terms: displayed } = live.campaign;
  const { txHash, outputIndex } = utxo.input;
  // Plutus encodes credentials without the Shelley network discriminator.
  if (!snapshot || snapshot.id !== id || snapshot.unit !== unit || snapshot.lovelace !== live.lovelace ||
      outputIndex !== 0 || !/^[a-f0-9]{64}$/i.test(txHash) ||
      [displayed.sponsor, displayed.developer, displayed.feeTo].some(address => parseAddress(address)?.networkId !== 0) ||
      displayed.title !== snapshot.campaign.terms.title || displayed.brief !== snapshot.campaign.terms.brief ||
      encodeCampaignDatum(snapshot.campaign) !== encodeCampaignDatum(live.campaign)) {
    throw new Error("Campaign snapshot does not match the Preprod output.");
  }
  const history = await mintHistory(read, "campaign", protocol.policyId, id);
  if (!history) throw new Error("Missing campaign mint history.");
  const tx = await history.lookup(history.opened);
  verifyStateTransaction(tx, unit);
  const first = tx.outputs.find(o => o.input.outputIndex === 0);
  const initial = first && parseLiveCampaign(first, protocol);
  const { terms, positions, evidence } = snapshot.campaign;
  if (!initial || initial.id !== id || !tx.body.referenceInputs?.length ||
      encodeCampaignDatum(initial.campaign) !== encodeCampaignDatum({ terms, positions: [], evidence: [] })) {
    throw new Error("Opening output or signed terms do not match this campaign.");
  }
  const sponsorKey = parseAddress(terms.sponsor)!.payment.hash;
  const developerKey = parseAddress(terms.developer)!.payment.hash;
  const range = verifyOpening(tx, protocol.policyId, id, sponsorKey);
  // Validate the invariant bounds without imposing today's Settings on history.
  const errors = validateTerms(terms, {
    open: true, minQuorum: 1, maxContributors: MAX_CONTRIBUTORS_CAP, fee: terms.fee, feeTo: terms.feeTo,
  }, range);
  if (errors.length) throw new Error(errors.join(" "));
  // The first contribution adds a position. Later spends never remove it.
  const atOpening = txHash.toLowerCase() === tx.id;
  if (atOpening !== (positions.length === 0) || (atOpening && evidence.length > 0)) {
    throw new Error("Campaign snapshot conflicts with the opening transaction.");
  }

  // Lookup verifies every required key. A fee witness alone proves no role.
  return {
    id, opened: tx.id, sponsorKey, developerKey, fee: tx.body.fee,
    required: [...tx.required], developerSigned: tx.required.has(developerKey),
    reviewersSigned: terms.approvers.filter(key => tx.required.has(key)),
  };
}
