use aiken/builtin.{blake2b_256, length_of_bytearray, serialise_data}
use aiken/collection/list
use aiken/interval.{Finite, IntervalBound}
use campaign/terms.{payment_key, text_fits, upper_end}
use campaign/types.{Campaign, Position} as campaign_types
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/transaction.{
  InlineDatum, NoDatum, Output, OutputReference, Transaction, ValidityRange,
  resolve_input,
}
use club/types.{Action, Ballot, Buy, Club, ClubTerms, Settle, Vote}

pub const reserve = 10_000_000

fn start_of(range: ValidityRange) -> Int {
  expect IntervalBound { bound_type: Finite(start), is_inclusive: True } = range.lower_bound
  start
}

fn total_units(members: List<Position>) -> Int {
  list.foldl(members, 0, fn(p, n) { n + p.units })
}

fn box(policy: PolicyId, name: AssetName, club: Club) -> Output {
  let balance = reserve + club.sales * club.terms.per_sale
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(balance) |> assets.add(policy, name, 1),
    datum: InlineDatum(club),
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

// Take membership from the authenticated campaign exactly once. No later
// transaction needs a reference to the project, which may already be closed.
fn source_matches(
  t: ClubTerms,
  campaign_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let project = list.expect_find(
    tx.reference_inputs,
    fn(i) {
      assets.quantity_of(i.output.value, campaign_policy, t.campaign_id) == 1
    },
  ).output
  expect project.address == from_script(campaign_policy)
  expect InlineDatum(raw) = project.datum
  expect campaign: Campaign = raw
  let paid = list.length(campaign.evidence)
  let next = list.expect_at(campaign.terms.milestones, paid)
  and {
    paid > 0,
    upper_end(tx.validity_range) <= next.deadline,
    campaign.terms.developer == t.developer,
    campaign.positions == t.members,
    total_units(t.members) == campaign.terms.goal,
  }
}

fn valid(t: ClubTerms, range: ValidityRange) -> Bool {
  let n = list.length(t.members)
  expect n >= 2 && n <= 8
  let total = total_units(t.members)
  expect total > 0 && total <= 1_000_000_000
  let keys = [
    payment_key(t.developer),
    payment_key(t.beneficiary),
    ..list.map(t.members, fn(p) { payment_key(p.refund_to) })
  ]
  let start = start_of(range)
  let end = upper_end(range)
  and {
    length_of_bytearray(t.campaign_id) == 32,
    list.unique(keys) == keys,
    text_fits(t.offer, 128),
    text_fits(t.proposal, 160),
    t.price <= 100_000_000_000_000,
    t.price >= 2 * t.per_sale,
    t.price - t.per_sale >= 2_000_000,
    t.grant >= 2_000_000 && t.grant <= 100_000_000_000_000,
    list.all(
      t.members,
      fn(p) { p.units > 0 && 3 * t.per_sale / 4 * p.units / total >= 2_000_000 },
    ),
    start < end && end < t.sales_close,
    t.sales_close + 120_000 <= t.vote_close,
    t.vote_close <= start + 31_536_000_000,
  }
}

pub fn open(
  seed: OutputReference,
  policy: PolicyId,
  campaign_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let name = blake2b_256(serialise_data(seed))
  expect [first, ..] = tx.outputs
  expect InlineDatum(raw) = first.datum
  expect club: Club = raw
  let t = club.terms
  and {
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    tx.mint == assets.from_asset(policy, name, 1),
    first == box(policy, name, Club { terms: t, sales: 0, ballots: [] }),
    list.has(tx.extra_signatories, payment_key(t.developer)),
    valid(t, tx.validity_range),
    source_matches(t, campaign_policy, tx),
  }
}

pub fn burn(policy: PolicyId, tx: Transaction) -> Bool {
  expect [(p, _, -1)] = assets.flatten(tx.mint)
  p == policy
}

// Count member positions once each, even when an address has a stake key.
fn approved(club: Club, total: Int) -> Bool {
  let supporters = list.filter(
    club.terms.members,
    fn(p) {
      list.has(
        club.ballots,
        Ballot { voter: payment_key(p.refund_to), approve: True },
      )
    },
  )
  list.length(supporters) >= 2 && total_units(supporters) * 2 > total
}

fn distributions(
  members: List<Position>,
  outputs: List<Output>,
  pool: Int,
  total: Int,
  remaining: Int,
) -> Bool {
  expect [member, ..rest] = members
  expect [out, ..later] = outputs
  if rest == [] {
    out == payout(member.refund_to, remaining)
  } else {
    let share = pool * member.units / total
    out == payout(member.refund_to, share) && distributions(
      rest,
      later,
      pool,
      total,
      remaining - share,
    )
  }
}

pub fn spend(
  club: Club,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let own = resolve_input(tx.inputs, own_ref)
  expect Address { payment_credential: Script(policy), stake_credential: None }
    = own.address
  expect [("", "", _), (token_policy, name, 1)] = assets.flatten(own.value)
  expect token_policy == policy && own == box(policy, name, club)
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
  expect [first, ..others] = tx.outputs
  let Club { terms: t, sales, ballots } = club
  let treasury = t.per_sale * sales
  let can_fund = treasury >= t.grant * 4
  let continues = fn(next) {
    tx.mint == assets.zero && first == box(policy, name, next)
  }
  when action is {
    Buy -> and {
        upper_end(tx.validity_range) <= t.sales_close,
        continues(Club { ..club, sales: sales + 1 }),
        list.expect_head(others) == payout(t.developer, t.price - t.per_sale),
      }
    Vote { voter, approve } -> {
      let updated = [
        Ballot { voter, approve },
        ..list.filter(ballots, fn(b) { b.voter != voter })
      ]
      and {
        can_fund,
        start_of(tx.validity_range) >= t.sales_close,
        upper_end(tx.validity_range) <= t.vote_close,
        list.has(tx.extra_signatories, voter),
        list.any(t.members, fn(p) { payment_key(p.refund_to) == voter }),
        continues(Club { ..club, ballots: updated }),
      }
    }
    Settle -> {
      let total = total_units(t.members)
      and {
        start_of(tx.validity_range) >= t.vote_close,
        tx.mint == assets.from_asset(policy, name, -1),
        first == payout(t.developer, reserve),
        if can_fund && approved(club, total) {
          expect [grant, ..shares] = others
          let pool = treasury - t.grant
          grant == payout(t.beneficiary, t.grant) && distributions(
            t.members,
            shares,
            pool,
            total,
            pool,
          )
        } else {
          sales == 0 || distributions(
            t.members,
            others,
            treasury,
            total,
            treasury,
          )
        },
      }
    }
  }
}
