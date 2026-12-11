use aiken/builtin.{length_of_bytearray}
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, IntervalBound}
use campaign/types.{Milestone, Rules, Terms}
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/transaction.{ValidityRange}

pub fn upper_end(range: ValidityRange) -> Int {
  expect IntervalBound { bound_type: Finite(end), is_inclusive: False } = range.upper_bound
  end
}

pub fn text_fits(bytes: ByteArray, limit: Int) -> Bool {
  bytes != #"" && length_of_bytearray(bytes) <= limit
}

fn valid_stake(address: Address) -> Bool {
  when address.stake_credential is {
    None -> True
    Some(Inline(VerificationKey(hash))) | Some(Inline(Script(hash))) ->
      length_of_bytearray(hash) == 28
    _ -> False
  }
}

pub fn payment_key(address: Address) -> VerificationKeyHash {
  expect VerificationKey(key) = address.payment_credential
  expect length_of_bytearray(key) == 28 && valid_stake(address)
  key
}

fn valid_milestones(ms: List<Milestone>, after: Int, latest: Int) -> Bool {
  when ms is {
    [] -> True
    [m, ..rest] -> and {
        m.unit_price >= 2_000_000,
        after < m.deadline,
        m.deadline <= latest,
        valid_milestones(rest, m.deadline, latest),
      }
  }
}

// Rule 5. Settings may tighten admission within these bounds.
pub fn valid(t: Terms, rules: Rules, range: ValidityRange) -> Bool {
  expect IntervalBound { bound_type: Finite(start), is_inclusive: True } = range.lower_bound
  let end = upper_end(range)
  let developer = payment_key(t.developer)
  let n = list.length(t.approvers)
  let fee_hash = when t.fee_to.payment_credential is {
    VerificationKey(hash) | Script(hash) -> hash
  }
  and {
    text_fits(t.title, 64),
    text_fits(t.brief, 1000),
    n <= 5,
    t.quorum >= 1 && t.quorum >= rules.min_quorum && t.quorum <= n,
    list.unique(t.approvers) == t.approvers,
    list.all(
      t.approvers,
      fn(k) { length_of_bytearray(k) == 28 && k != developer },
    ),
    t.minimum >= 1 && t.minimum <= t.goal,
    t.goal <= t.minimum * 50 && t.goal <= t.minimum * rules.max_contributors,
    t.milestones != [] && list.length(t.milestones) <= 4,
    end < t.funding_deadline,
    valid_milestones(t.milestones, t.funding_deadline, start + 31_536_000_000),
    t.fee == rules.fee && t.fee >= 0 && t.fee <= 500,
    t.fee_to == rules.fee_to && length_of_bytearray(fee_hash) == 28 && valid_stake(
      t.fee_to,
    ),
  }
}
