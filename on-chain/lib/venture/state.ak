use aiken/builtin.{blake2b_256, length_of_bytearray, serialise_data}
use aiken/collection/list
use campaign/terms.{payment_key, text_fits} as campaign_terms
use campaign/types.{Position, Rules} as campaign_types
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  resolve_input,
}
use club/types.{Ballot} as club_types
use venture/terms
use venture/types.{
  Action, Back, Buy, Deliver, Resolve, Settle, Venture, VentureTerms, Vote,
}

pub const reserve = 15_000_000

fn key_input(input: Input) -> Bool {
  when input.output.address.payment_credential is {
    VerificationKey(_) -> True
    Script(_) -> False
  }
}

fn box(
  policy: PolicyId,
  name: AssetName,
  state: Venture,
  balance: Lovelace,
) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(balance) |> assets.add(policy, name, 1),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn open(
  seed: OutputReference,
  policy: PolicyId,
  rules: Rules,
  tx: Transaction,
) -> Bool {
  expect [first, ..] = tx.outputs
  expect InlineDatum(raw) = first.datum
  expect state: Venture = raw
  let t = state.terms
  let name = blake2b_256(serialise_data(seed))
  let initial = Venture {
    terms: t,
    positions: [],
    evidence: None,
    ballots: [],
    sales_close: None,
    sales: 0,
  }
  and {
    terms.valid(t, rules, tx.validity_range),
    list.has(tx.extra_signatories, payment_key(t.developer)),
    list.all(tx.inputs, key_input),
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    tx.mint == assets.from_asset(policy, name, 1),
    first == box(policy, name, initial, reserve),
  }
}

// The only minted token is always locked by spend, which checks its exact
// name and every required payout before allowing a burn.
pub fn burn(policy: PolicyId, tx: Transaction) -> Bool {
  expect [(p, name, -1)] = assets.flatten(tx.mint)
  p == policy && length_of_bytearray(name) == 32
}

fn total_units(positions: List<Position>) -> Int {
  list.foldl(positions, 0, fn(p, n) { n + p.units })
}

// Partition positions, not ballots. Each key is counted once and both
// groups retain the original deposit order even after a change of vote.
fn split(state: Venture) -> (List<Position>, List<Position>) {
  list.partition(
    state.positions,
    fn(p) {
      list.has(
        state.ballots,
        Ballot { voter: payment_key(p.refund_to), approve: True },
      )
    },
  )
}

fn payout(address: Address, amount: Lovelace) -> Output {
  Output {
    address,
    value: assets.from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn refunds(
  positions: List<Position>,
  outputs: List<Output>,
  price: Lovelace,
) -> Bool {
  when positions is {
    [] -> True
    [p, ..ps] -> {
      expect [out, ..rest] = outputs
      out == payout(p.refund_to, p.units * price) && refunds(ps, rest, price)
    }
  }
}

fn release(
  t: VentureTerms,
  yes_units: Int,
  dissent: List<Position>,
  outputs: List<Output>,
) -> Bool {
  let gross = yes_units * t.unit_price
  let fee = gross * t.fee / 10_000
  expect [developer, ..rest] = outputs
  if fee >= 2_000_000 {
    expect [protocol, ..later] = rest
    and {
      developer == payout(t.developer, gross - fee),
      protocol == payout(t.fee_to, fee),
      refunds(dissent, later, t.unit_price),
    }
  } else {
    developer == payout(t.developer, gross) && refunds(
      dissent,
      rest,
      t.unit_price,
    )
  }
}

fn shares(
  supporters: List<Position>,
  outputs: List<Output>,
  pool: Lovelace,
  units: Int,
  remaining: Lovelace,
) -> Bool {
  expect [p, ..ps] = supporters
  expect [out, ..rest] = outputs
  if ps == [] {
    out == payout(p.refund_to, remaining)
  } else {
    let amount = pool * p.units / units
    out == payout(p.refund_to, amount) && shares(
      ps,
      rest,
      pool,
      units,
      remaining - amount,
    )
  }
}

pub fn spend(
  state: Venture,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let own = resolve_input(tx.inputs, own_ref)
  expect Script(policy) = own.address.payment_credential
  expect [("", "", balance),
        (token_policy, name, 1)] = assets.flatten(own.value)
  expect token_policy == policy && length_of_bytearray(name) == 32
  expect own == box(policy, name, state, balance)
  expect
    list.all(tx.inputs, fn(i) { i.output_reference == own_ref || key_input(i) })
  expect [first, ..others] = tx.outputs

  let (start, end) = terms.bounds(tx.validity_range)
  let Venture { terms: t, positions, evidence, ballots, sales_close, sales } = state
  let units = total_units(positions)
  let pool = sales * t.per_sale
  let pending = sales_close == None
  expect
    balance == reserve + if pending {
      units * t.unit_price
    } else {
      pool
    }

  let continues = fn(next, amount) {
    tx.mint == assets.zero && first == box(policy, name, next, amount)
  }
  let closes = fn() {
    tx.mint == assets.from_asset(policy, name, -1) && first == payout(
      t.developer,
      reserve,
    )
  }

  when action is {
    Back { refund_to, units: count } -> {
      let key = payment_key(refund_to)
      let left = t.goal - units - count
      let updated = list.concat(
        positions,
        [Position { refund_to, units: count }],
      )
      and {
        pending && evidence == None && end <= t.funding_deadline,
        list.has(tx.extra_signatories, key),
        key != payment_key(t.developer),
        !list.any(positions, fn(p) { payment_key(p.refund_to) == key }),
        count > 0 && count < t.goal && left >= 0,
        list.length(updated) + left >= t.quorum,
        continues(
          Venture { ..state, positions: updated },
          balance + count * t.unit_price,
        ),
      }
    }
    Deliver { evidence: note } -> and {
        pending && evidence == None && units == t.goal,
        end <= t.delivery_deadline && text_fits(note, 128),
        list.has(tx.extra_signatories, payment_key(t.developer)),
        continues(Venture { ..state, evidence: Some(note) }, balance),
      }
    Vote { voter, approve } -> {
      let updated = [
        Ballot { voter, approve },
        ..list.filter(ballots, fn(b) { b.voter != voter })
      ]
      and {
        pending && evidence != None && end <= t.vote_close,
        list.has(tx.extra_signatories, voter),
        list.any(positions, fn(p) { payment_key(p.refund_to) == voter }),
        continues(Venture { ..state, ballots: updated }, balance),
      }
    }
    Resolve -> {
      let due = if units < t.goal {
        t.funding_deadline
      } else if evidence == None {
        t.delivery_deadline
      } else {
        t.vote_close
      }
      expect pending && start >= due
      let (yes, dissent) = split(state)
      let yes_units = total_units(yes)
      if units == t.goal && evidence != None && yes_units >= t.minimum_yes && list.length(
        yes,
      ) >= t.quorum {
        let deadline = end + t.sale_window
        and {
          deadline <= terms.max_time,
          continues(Venture { ..state, sales_close: Some(deadline) }, reserve),
          release(t, yes_units, dissent, others),
        }
      } else {
        closes() && refunds(positions, others, t.unit_price)
      }
    }
    Buy { buyer } -> {
      expect Some(deadline) = sales_close
      and {
        end <= deadline && ( sales + 1 ) * t.price <= terms.max_value,
        // A receipt can identify the buyer from the signed transaction body.
        length_of_bytearray(buyer) == 28 && tx.extra_signatories == [buyer],
        continues(Venture { ..state, sales: sales + 1 }, balance + t.per_sale),
        list.expect_head(others) == payout(t.developer, t.price - t.per_sale),
      }
    }
    Settle -> {
      expect Some(deadline) = sales_close
      expect start >= deadline && closes()
      if sales == 0 {
        True
      } else {
        let (yes, _) = split(state)
        shares(yes, others, pool, total_units(yes), pool)
      }
    }
  }
}
