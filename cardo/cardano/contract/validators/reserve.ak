use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Script, VerificationKey, from_verification_key}
use cardano/assets
use cardano/transaction.{Input, OutputReference, Transaction}

/// One independently funded ADA output per cycle. The opaque mandate is
/// for off-chain reconciliation. The spending identity is the output reference.
pub type Reserve {
  owner: VerificationKeyHash,
  operator: VerificationKeyHash,
  mandate: ByteArray,
  start: Int,
  end: Int,
  amount: Int,
}

pub type Action {
  Collect
  Reclaim
}

fn in_cycle(range: Interval, start: Int, end: Int) -> Bool {
  when (range.lower_bound.bound_type, range.upper_bound.bound_type) is {
    (Finite(lower), Finite(upper)) -> and {
        start <= lower,
        lower < upper,
        upper < end || upper == end && !range.upper_bound.is_inclusive,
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

fn collect(terms: Reserve, own: OutputReference, tx: Transaction) -> Bool {
  // An output paying the operator cannot satisfy two reserves at once.
  expect [input] = list.filter(tx.inputs, script_input)
  let value = assets.from_lovelace(terms.amount)
  let recipient = from_verification_key(terms.operator)
  and {
    input.output_reference == own,
    bytearray.length(terms.owner) == 28,
    bytearray.length(terms.operator) == 28,
    bytearray.length(terms.mandate) == 32,
    terms.amount > 0,
    input.output.value == value,
    list.has(tx.extra_signatories, terms.operator),
    in_cycle(tx.validity_range, terms.start, terms.end),
    list.any(tx.outputs, fn(o) { o.address == recipient && o.value == value }),
  }
}

validator reserve {
  spend(
    datum: Option<Reserve>,
    action: Action,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(terms) = datum
    when action is {
      Collect -> collect(terms, own, tx)
      // The owner may cancel before expiry or recover a misfunded output.
      Reclaim -> list.has(tx.extra_signatories, terms.owner)
    }
  }

  else(_) {
    fail
  }
}
