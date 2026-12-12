import {
  type Data, networkConfig, output, slotAt, timeAt, type TxBuilder, type TxPart, validity,
} from "@meshsdk/core";
import { parseAddress } from "./datum.js";
import { defaultTxTtlMs, roundValidityInward, type StateTxContext } from "./transactions.js";

export function windowFor(
  ctx: StateTxContext, now: number, earliest?: number, deadline?: number, maxSpan?: number,
) {
  const config = networkConfig(ctx.network);
  const start = timeAt(config, slotAt(config, now, "down"));
  const bounds = roundValidityInward({
    from: Math.max(start, earliest ?? start),
    until: Math.min(now + defaultTxTtlMs(ctx.network), deadline ?? Infinity, start + (maxSpan ?? Infinity)),
  }, ctx.network);
  if (bounds.from! > now || bounds.until! <= now) {
    throw new Error("This action is not available at the current chain tip.");
  }
  return { from: bounds.from!, until: bounds.until!, part: validity({
    invalidBefore: bounds.invalidBefore!, invalidHereafter: bounds.invalidHereafter!,
  }) };
}

export async function memberSeed(builder: TxBuilder, ctx: StateTxContext) {
  const payer = await builder.readPayer(ctx.payer);
  const candidates = payer.utxos.filter(u => !u.script && parseAddress(u.address)?.payment.kind === "key");
  // Prefer a large input so the wallet can keep a smaller one as collateral.
  const chosen = candidates.sort((a, b) => a.value.lovelace > b.value.lovelace ? -1 :
    a.value.lovelace < b.value.lovelace ? 1 : 0)[0];
  if (!chosen) throw new Error("A funded wallet is required for the opening deposit.");
  return { txHash: chosen.txHash, outputIndex: chosen.outputIndex };
}

type Payment = { address: string; lovelace: bigint; role: string };

/** The state output (when present) always precedes exact, ordered ADA payouts.
 * Check the amounts after the builder has applied minimum ADA and change. */
export async function buildMemberPayments<T extends Payment>(
  ctx: StateTxContext, builder: TxBuilder, parts: TxPart[], window: ReturnType<typeof windowFor>,
  state: { id: string; datum: Data; payment: T } | null, payouts: T[],
) {
  const recipients: T[] = [];
  if (state) {
    const { id, datum, payment } = state;
    parts.push(output({
      address: payment.address,
      value: { lovelace: payment.lovelace, [ctx.protocol.policyId + id]: 1n },
      datum: { type: "inline", data: datum },
    }));
    recipients.push(payment);
  }
  for (const p of payouts) {
    parts.push(output({ address: p.address, value: { lovelace: p.lovelace } }));
    recipients.push(p);
  }
  const built = await builder.build([...parts, window.part], { payer: ctx.payer });
  for (const [i, expected] of recipients.entries()) {
    const actual = built.outputs[i];
    if (actual?.address !== expected.address || actual.value.lovelace !== expected.lovelace) {
      throw new Error("The built transaction does not match the required payments.");
    }
  }
  return {
    built, txHash: built.txHash, cbor: built.tx,
    summary: {
      recipients, fee: built.fee, closed: !state, validFrom: window.from, validUntil: window.until,
    },
  };
}
