import type { Rules, SettingsRef, Venture, VentureTerms } from "cardao-build-off-chain";

import { loadOffChainLibrary } from "../lib/offchain";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { ProviderPlan } from "./config";
import {
  computeProtocolFee, formatAda, parseAdaToLovelace, parseUtcDateTimeLocal, toUtcDateTimeLocalValue, utf8ByteLength,
} from "./format";
import { loadCampaignChain } from "./protocol";
import { createMeshProvider } from "./provider";
import { safeVentureText, VentureReviewError } from "./ventureActions";

const MAX_AMOUNT = 100_000_000_000_000n;
const MIN_AMOUNT = 2_000_000n;
const CONTACT_SEPARATOR = " · Contact ";
export const SERVICE_CONTACT_BYTES = 128 - utf8ByteLength(CONTACT_SEPARATOR);
type Prices = { unitPrice: string; price: string; perSale: string };

export async function loadVentureOpening(plan: ProviderPlan, session: ConnectedWalletSession | null, settings: SettingsRef) {
  const { provider, offchain } = session ? await loadCampaignChain(plan, session)
    : { provider: await createMeshProvider(plan), offchain: await loadOffChainLibrary() };
  const source = await offchain.findSettingsUtxo(provider, settings);
  if (!source?.output.plutusData) throw new VentureReviewError("No confirmed project settings are available.");
  const { rules } = offchain.decodeSettings(source.output.plutusData, 0).state;
  return { rules, reserve: offchain.VENTURE_RESERVE };
}

function requiredKeys(minQuorum: number) {
  return Math.max(2, minQuorum);
}

export function ventureUnitOptions(
  rules: Pick<Rules, "minQuorum" | "maxContributors"> | null, requestedGoal: number, requestedYes: number,
) {
  const quorum = requiredKeys(rules?.minQuorum ?? 2);
  const cap = Math.min(7, rules?.maxContributors ?? 7);
  const goals = [2, 3, 4, 5, 6, 7].filter(n => n >= quorum && n <= cap);
  const goal = Math.max(quorum, Math.min(requestedGoal, cap));
  const approvals = goals.filter(n => n > goal / 2 && n <= goal);
  const minimumYes = Math.max(approvals[0] ?? quorum, Math.min(requestedYes, goal));
  return { goals, approvals, goal, minimumYes, quorum };
}

export function backingLimit(terms: Pick<VentureTerms, "goal" | "quorum">, backers: number, fundedUnits: number) {
  const otherKeysNeeded = Math.max(0, terms.quorum - backers - 1);
  return terms.goal - fundedUnits - otherKeysNeeded;
}

export function saleAvailable(v: Venture) {
  return BigInt(v.sales + 1) * v.terms.price <= MAX_AMOUNT;
}

function amount(raw: string) {
  return raw.length > 24 || raw.includes(",") ? null : parseAdaToLovelace(raw);
}

export function ventureBudget(goal: number, minimumYes: number, prices: Prices, fee: VentureTerms["fee"] | undefined) {
  const unitPrice = amount(prices.unitPrice);
  const price = amount(prices.price);
  const perSale = amount(prices.perSale);
  const invalid = (field: keyof Prices, problem: string) => ({ field, problem });
  if (unitPrice === null || unitPrice < MIN_AMOUNT || unitPrice * BigInt(goal) > MAX_AMOUNT) {
    return invalid("unitPrice", `Set each unit between 2 tADA and ${formatAda(MAX_AMOUNT / BigInt(goal))}.`);
  }
  const minimumPool = MIN_AMOUNT * BigInt(goal);
  if (price === null || price < minimumPool + MIN_AMOUNT || price > MAX_AMOUNT) {
    return invalid("price", `Set the sale price between ${formatAda(minimumPool + MIN_AMOUNT)} and 100 million tADA.`);
  }
  if (perSale === null || perSale < minimumPool || price - perSale < MIN_AMOUNT) {
    return invalid("perSale", `Set the pool share between ${formatAda(minimumPool)} and ${formatAda(price - MIN_AMOUNT)}.`);
  }
  const target = BigInt(goal) * unitPrice;
  const minimumGross = BigInt(minimumYes) * unitPrice;
  return {
    field: null, problem: null, goal, minimumYes, unitPrice, price, perSale, target, minimumGross,
    minimumFee: fee === undefined ? null : computeProtocolFee(minimumGross, BigInt(fee)),
    fullFee: fee === undefined ? null : computeProtocolFee(target, BigInt(fee)),
    developerPerSale: price - perSale,
  };
}

export function publicVentureText(text: string, label: string, maxBytes: number) {
  const value = text.trim();
  if (!safeVentureText(value) || utf8ByteLength(value) > maxBytes) {
    throw new VentureReviewError(`Use 1 to ${maxBytes} UTF-8 bytes for ${label}, without hidden characters.`);
  }
  return value;
}

export function readVentureTerms(
  form: FormData, budget: ReturnType<typeof ventureBudget>, developer: string, rules: Rules,
): VentureTerms {
  if (budget.field !== null) throw new VentureReviewError(budget.problem);
  const { goal, minimumYes, unitPrice, price, perSale } = budget;
  const field = (name: string) => String(form.get(name) ?? "").trim();
  function utc(name: string) {
    const raw = field(name);
    const value = parseUtcDateTimeLocal(raw);
    if (value === null || toUtcDateTimeLocalValue(value) !== raw) {
      throw new VentureReviewError("Enter a valid UTC date and time for each deadline.");
    }
    return value;
  }
  const duration = field("duration");
  const unit = field("durationUnit");
  const minutes = unit === "days" ? 1440 : unit === "hours" ? 60 : unit === "minutes" ? 1 : 0;
  const saleWindow = Number(duration) * minutes * 60_000;
  if (!/^\d+$/.test(duration) || !Number.isSafeInteger(saleWindow) || saleWindow <= 0) {
    throw new VentureReviewError("Enter a whole number of minutes, hours or days for sales.");
  }
  const service = publicVentureText(field("offer"), "the service", SERVICE_CONTACT_BYTES);
  const contact = publicVentureText(field("contact"), "the public contact", SERVICE_CONTACT_BYTES);
  if (utf8ByteLength(service + contact) > SERVICE_CONTACT_BYTES) {
    throw new VentureReviewError(`Shorten the service and contact to ${SERVICE_CONTACT_BYTES} UTF-8 bytes together.`);
  }
  const offer = service + CONTACT_SEPARATOR + contact;
  return {
    title: publicVentureText(field("title"), "the title", 64),
    brief: publicVentureText(field("brief"), "the brief", 384),
    developer, goal, minimumYes, unitPrice, offer, price, perSale, saleWindow,
    fundingDeadline: utc("fundingDeadline"), deliveryDeadline: utc("deliveryDeadline"), voteClose: utc("voteClose"),
    quorum: requiredKeys(rules.minQuorum), fee: rules.fee, feeTo: rules.feeTo,
  };
}
