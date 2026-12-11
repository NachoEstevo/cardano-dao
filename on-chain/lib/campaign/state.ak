use aiken/builtin.{blake2b_256, serialise_data}
use aiken/collection/list
use aiken/interval.{Finite}
use campaign/terms
use campaign/types.{
  Action, Campaign, Contribute, Milestone, Pay, Position, Refund, Rules,
}
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/transaction.{
  InlineDatum, NoDatum, Output, OutputReference, Transaction, resolve_input,
}

fn campaign_output(
  policy: PolicyId,
  name: AssetName,
  amount: Lovelace,
  state: Campaign,
) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(amount) |> assets.add(policy, name, 1),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn create(
  seed: OutputReference,
  policy: PolicyId,
  rules: Rules,
  tx: Transaction,
) -> Bool {
  let name = blake2b_256(serialise_data(seed))
  expect [first, ..] = tx.outputs
  expect InlineDatum(raw) = first.datum
  expect state: Campaign = raw
  let t = state.terms
  and {
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    tx.mint == assets.from_asset(policy, name, 1),
    first == campaign_output(
      policy,
      name,
      t.reserve,
      Campaign { terms: t, positions: [], evidence: [] },
    ),
    list.has(tx.extra_signatories, terms.payment_key(t.sponsor)),
    rules.open,
    terms.valid(t, rules, tx.validity_range),
  }
}

pub fn burn(policy: PolicyId, tx: Transaction) -> Bool {
  expect [(p, _, -1)] = assets.flatten(tx.mint)
  p == policy
}

fn credit(positions: List<Position>, who: Address, units: Int) -> List<Position> {
  when positions is {
    [] -> [Position { refund_to: who, units }]
    [p, ..rest] ->
      if p.refund_to == who {
        [Position { ..p, units: p.units + units }, ..rest]
      } else {
        [p, ..credit(rest, who, units)]
      }
  }
}

fn price(ms: List<Milestone>) -> Lovelace {
  list.foldl(ms, 0, fn(m, sum) { sum + m.unit_price })
}

fn payout(address: Address, amount: Lovelace) -> Output {
  Output {
    address,
    value: assets.from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn pays_at_least(out: Output, who: Address, minimum: Lovelace) -> Bool {
  let amount = assets.expect_lovelace_of(out.value)
  amount >= minimum && out == payout(who, amount)
}

// Rule 21. Each position consumes a separate output, even for overlapping roles.
fn refunds(
  positions: List<Position>,
  outputs: List<Output>,
  rate: Lovelace,
) -> Bool {
  when positions is {
    [] -> True
    [p, ..ps] -> {
      expect [out, ..rest] = outputs
      pays_at_least(out, p.refund_to, p.units * rate) && refunds(ps, rest, rate)
    }
  }
}

pub fn spend(
  state: Campaign,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let own = resolve_input(tx.inputs, own_ref)
  expect Address { payment_credential: Script(policy), stake_credential: None }
    = own.address
  expect [("", "", balance),
        (token_policy, name, 1)] = assets.flatten(own.value)
  expect token_policy == policy
  expect
    list.all(
      tx.inputs,
      fn(i) {
        when i.output.address.payment_credential is {
          VerificationKey(_) -> True
          Script(_) -> i.output_reference == own_ref
        }
      },
    )
  expect [first, ..outputs] = tx.outputs
  let Campaign { terms: t, positions, evidence } = state
  let left = t.goal - list.foldl(positions, 0, fn(p, sum) { sum + p.units })
  let continues = fn(next, amount) {
    tx.mint == assets.zero && first == campaign_output(
      policy,
      name,
      amount,
      next,
    )
  }
  let closes = fn() {
    tx.mint == assets.from_asset(policy, name, -1) && pays_at_least(
      first,
      t.sponsor,
      t.reserve,
    )
  }
  let agree = fn() {
    list.count(t.approvers, fn(k) { list.has(tx.extra_signatories, k) }) >= t.quorum
  }
  when action is {
    Contribute { refund_to, units } -> and {
        terms.upper_end(tx.validity_range) <= t.funding_deadline,
        list.has(tx.extra_signatories, terms.payment_key(refund_to)),
        units > 0 && units <= left && ( units >= t.minimum || units == left ),
        continues(
          Campaign { ..state, positions: credit(positions, refund_to, units) },
          balance + units * price(t.milestones),
        ),
      }
    Pay { evidence: note } -> {
      expect [next, ..later] = list.drop(t.milestones, list.length(evidence))
      let payment = t.goal * next.unit_price
      let fee = payment * t.fee / 10_000
      let payable_fee = if fee >= 2_000_000 {
        fee
      } else {
        0
      }
      expect [developer, ..rest] = outputs
      and {
        left == 0,
        terms.upper_end(tx.validity_range) <= next.deadline,
        agree(),
        terms.text_fits(note, 128) && !list.has(evidence, note),
        developer == payout(t.developer, payment - payable_fee),
        payable_fee == 0 || list.expect_head(rest) == payout(
          t.fee_to,
          payable_fee,
        ),
        if later == [] {
          closes()
        } else {
          continues(
            Campaign { ..state, evidence: list.concat(evidence, [note]) },
            balance - payment,
          )
        },
      }
    }
    Refund -> {
      let unpaid = list.drop(t.milestones, list.length(evidence))
      let deadline = if left == 0 {
        list.expect_head(unpaid).deadline
      } else {
        t.funding_deadline
      }
      let due = when tx.validity_range.lower_bound.bound_type is {
        Finite(start) -> start >= deadline
        _ -> False
      }
      and {
        due || agree(),
        refunds(positions, outputs, price(unpaid)),
        closes(),
      }
    }
  }
}
