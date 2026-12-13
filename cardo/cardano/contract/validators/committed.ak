use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Script, VerificationKey, from_verification_key}
use cardano/assets
use cardano/transaction.{Input, OutputReference, Transaction}

/// A fixed ADA commitment for one cycle. The attestor checks the external
/// settlement off-chain and signs this exact transaction with the operator.
pub type Committed {
  owner: VerificationKeyHash,
  operator: VerificationKeyHash,
  attestor: VerificationKeyHash,
  mandate: ByteArray,
  start: Int,
  deadline: Int,
  amount: Int,
}

pub type Action {
  Collect
  Reclaim
}

fn in_cycle(range: Interval, start: Int, deadline: Int) -> Bool {
  when (range.lower_bound.bound_type, range.upper_bound.bound_type) is {
    (Finite(lower), Finite(upper)) -> and {
        start <= lower,
        lower < upper,
        upper < deadline || upper == deadline && !range.upper_bound.is_inclusive,
      }
    _ -> False
  }
}

fn script_input(input: Input) -> Bool {
  when input.output.address.payment_credential is {
    Script(_) -> True
    VerificationKey(_) -> False
  }
}

fn collect(terms: Committed, own: OutputReference, tx: Transaction) -> Bool {
  // One operator payment cannot satisfy multiple reserves.
  expect [input] = list.filter(tx.inputs, script_input)
  let value = assets.from_lovelace(terms.amount)
  let recipient = from_verification_key(terms.operator)
  and {
    input.output_reference == own,
    bytearray.length(terms.owner) == 28,
    bytearray.length(terms.operator) == 28,
    bytearray.length(terms.attestor) == 28,
    terms.owner != terms.operator,
    terms.owner != terms.attestor,
    terms.operator != terms.attestor,
    bytearray.length(terms.mandate) == 32,
    terms.amount > 0,
    input.output.value == value,
    list.has(tx.extra_signatories, terms.operator),
    list.has(tx.extra_signatories, terms.attestor),
    in_cycle(tx.validity_range, terms.start, terms.deadline),
    list.any(tx.outputs, fn(o) { o.address == recipient && o.value == value }),
  }
}

validator committed {
  spend(
    datum: Option<Committed>,
    action: Action,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(terms) = datum
    when action is {
      Collect -> collect(terms, own, tx)
      Reclaim -> {
        expect Finite(lower) = tx.validity_range.lower_bound.bound_type
        lower >= terms.deadline && list.has(tx.extra_signatories, terms.owner)
      }
    }
  }

  else(_) {
    fail
  }
}
