use aiken/builtin.{blake2b_256, length_of_bytearray, serialise_data}
use aiken/collection/list
use aiken/interval.{Finite, IntervalBound}
use campaign/terms.{payment_key, text_fits, upper_end}
use campaign/types.{Position, Rules} as campaign_types
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  ValidityRange, resolve_input,
}
use club/types.{Ballot} as club_types
use contracts_library/dao/proposal/winner.{winner}
use contracts_library/smart_wallet/withdrawal_scripts/lovelace_spending_limit_logic.{
  lovelace_delta_below_bound,
}
use treasury/types.{
  Action, Buy, Invoice, Join, Propose, Resolve, Settle, Treasury, TreasuryTerms,
  Vote,
}

pub const reserve = 15_000_000

const max_value = 100_000_000_000_000

fn start_of(range: ValidityRange) -> Int {
  expect IntervalBound { bound_type: Finite(start), is_inclusive: True } = range.lower_bound
  start
}

fn total_units(members: List<Position>) -> Int {
  list.foldl(members, 0, fn(p, n) { n + p.units })
}

fn valid(t: TreasuryTerms, range: ValidityRange) -> Bool {
  let count = list.length(t.members)
  expect count >= 2 && count <= 8
  let keys = list.map(t.members, fn(p) { payment_key(p.refund_to) })
  let total = total_units(t.members)
  let target = total * t.unit_price
  let start = start_of(range)
  let end = upper_end(range)
  and {
    list.unique(keys) == keys,
    t.unit_price > 0,
    list.all(
      t.members,
      fn(p) { p.units > 0 && p.units * t.unit_price >= 4_000_000 },
    ),
    total <= 1_000_000_000 && target <= max_value,
    text_fits(t.name, 64),
    text_fits(t.purpose, 256),
    text_fits(t.offer, 128),
    t.price >= 2_000_000 && t.price <= max_value,
    t.max_invoice >= 2_000_000 && t.max_invoice * 4 <= target,
    t.spend_limit >= t.max_invoice && t.spend_limit * 2 <= target,
    start < end && end < t.funding_deadline,
    t.vote_window >= 120_000 && t.vote_window <= 604_800_000,
    t.funding_deadline + t.vote_window + 120_000 <= t.closes_at,
    t.closes_at <= start + 31_536_000_000,
  }
}

fn key_input(input: Input) -> Bool {
  when input.output.address.payment_credential is {
    VerificationKey(_) -> True
    Script(_) -> False
  }
}

fn box(
  policy: PolicyId,
  name: AssetName,
  treasury: Treasury,
  balance: Lovelace,
) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(balance) |> assets.add(policy, name, 1),
    datum: InlineDatum(treasury),
    reference_script: None,
  }
}

fn payout(address: Address, amount: Lovelace) -> Output {
  Output {
    address,
    value: assets.from_lovelace(amount),
    datum: NoDatum,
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
  expect treasury: Treasury = raw
  let t = treasury.terms
  let founder = list.expect_head(t.members)
  let key = payment_key(founder.refund_to)
  let name = blake2b_256(serialise_data(seed))
  let initial = Treasury {
    terms: t,
    joined: [key],
    sales: 0,
    spent: 0,
    proposers: [],
    pending: None,
  }
  and {
    rules.open,
    list.all(tx.inputs, key_input),
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    tx.mint == assets.from_asset(policy, name, 1),
    list.has(tx.extra_signatories, key),
    valid(t, tx.validity_range),
    first == box(policy, name, initial, reserve + founder.units * t.unit_price),
  }
}

// The spending purpose checks the exact token name and settlement outputs.
pub fn burn(policy: PolicyId, tx: Transaction) -> Bool {
  expect [(p, name, -1)] = assets.flatten(tx.mint)
  p == policy && length_of_bytearray(name) == 32
}

// Count each position once. Uncast votes carry the same weight as a no.
fn approved(members: List<Position>, ballots: List<Ballot>, total: Int) -> Bool {
  let supporters = list.filter(
    members,
    fn(p) {
      list.has(
        ballots,
        Ballot { voter: payment_key(p.refund_to), approve: True },
      )
    },
  )
  let yes = total_units(supporters)
  list.length(supporters) >= 2 && winner([yes, total - yes]) == Some((0, yes))
}

// With incomplete funding the pool is exactly total * unit_price, so the
// same division returns every deposit without rounding.
fn distribute(
  members: List<Position>,
  outputs: List<Output>,
  pool: Lovelace,
  total: Int,
  remaining: Lovelace,
) -> Bool {
  expect [member, ..rest] = members
  expect [out, ..later] = outputs
  if rest == [] {
    out == payout(member.refund_to, remaining)
  } else {
    let share = pool * member.units / total
    out == payout(member.refund_to, share) && distribute(
      rest,
      later,
      pool,
      total,
      remaining - share,
    )
  }
}

pub fn spend(
  treasury: Treasury,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let own = resolve_input(tx.inputs, own_ref)
  expect Script(policy) = own.address.payment_credential
  expect [("", "", balance),
        (token_policy, name, 1)] = assets.flatten(own.value)
  expect token_policy == policy && length_of_bytearray(name) == 32
  expect own == box(policy, name, treasury, balance)
  expect
    list.all(tx.inputs, fn(i) { i.output_reference == own_ref || key_input(i) })
  expect [first, ..others] = tx.outputs

  let Treasury { terms: t, joined, sales, spent, proposers, pending } = treasury
  // Open and Join keep joined a distinct subset of the immutable members.
  // Preserve terms order, including when members joined out of order.
  let funded = list.length(joined) == list.length(t.members)
  let participants = if funded {
    t.members
  } else {
    list.filter(t.members, fn(p) { list.has(joined, payment_key(p.refund_to)) })
  }
  let units = total_units(participants)
  let pool = units * t.unit_price + sales * t.price - spent
  expect balance == reserve + pool
  let continues = fn(next, amount) {
    tx.mint == assets.zero && first == box(policy, name, next, amount)
  }
  when action is {
    Join { member } -> {
      let position = list.expect_find(
        t.members,
        fn(p) { payment_key(p.refund_to) == member },
      )
      and {
        upper_end(tx.validity_range) <= t.funding_deadline,
        !list.has(joined, member),
        list.has(tx.extra_signatories, member),
        continues(
          Treasury { ..treasury, joined: [member, ..joined] },
          balance + position.units * t.unit_price,
        ),
      }
    }
    Buy -> and {
        funded,
        upper_end(tx.validity_range) <= t.closes_at,
        ( sales + 1 ) * t.price <= max_value,
        continues(Treasury { ..treasury, sales: sales + 1 }, balance + t.price),
      }
    Propose { proposer, recipient, title, evidence, amount } -> {
      let start = start_of(tx.validity_range)
      let end = upper_end(tx.validity_range)
      let vote_close = end + t.vote_window
      let invoice = Invoice {
        proposer,
        recipient,
        title,
        evidence,
        amount,
        vote_close,
        ballots: [],
      }
      and {
        funded && pending == None,
        list.has(joined, proposer) && !list.has(proposers, proposer),
        list.has(tx.extra_signatories, proposer),
        !list.has(joined, payment_key(recipient)),
        text_fits(title, 128) && text_fits(evidence, 128),
        amount >= 2_000_000 && amount <= t.max_invoice,
        spent + amount <= t.spend_limit,
        start < end && end - start <= 120_000,
        vote_close <= t.closes_at,
        continues(
          Treasury {
            ..treasury,
            proposers: [proposer, ..proposers],
            pending: Some(invoice),
          },
          balance,
        ),
      }
    }
    Vote { voter, approve } -> {
      expect Some(invoice) = pending
      let ballots = [
        Ballot { voter, approve },
        ..list.filter(invoice.ballots, fn(b) { b.voter != voter })
      ]
      let updated = Invoice { ..invoice, ballots }
      and {
        funded,
        upper_end(tx.validity_range) <= invoice.vote_close,
        list.has(joined, voter) && list.has(tx.extra_signatories, voter),
        continues(Treasury { ..treasury, pending: Some(updated) }, balance),
      }
    }
    Resolve -> {
      expect Some(invoice) = pending
      expect funded && start_of(tx.validity_range) >= invoice.vote_close
      let cleared = Treasury { ..treasury, pending: None }
      if approved(t.members, invoice.ballots, units) {
        let amount = invoice.amount
        and {
          spent + amount <= t.spend_limit,
          continues(
            Treasury { ..cleared, spent: spent + amount },
            balance - amount,
          ),
          lovelace_delta_below_bound(own.value, first.value, t.max_invoice + 1),
          list.expect_head(others) == payout(invoice.recipient, amount),
        }
      } else {
        continues(cleared, balance)
      }
    }
    Settle -> {
      let due = if funded {
        t.closes_at
      } else {
        t.funding_deadline
      }
      and {
        pending == None,
        start_of(tx.validity_range) >= due,
        tx.mint == assets.from_asset(policy, name, -1),
        first == payout(list.expect_head(t.members).refund_to, reserve),
        distribute(participants, others, pool, units, pool),
      }
    }
  }
}
