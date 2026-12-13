use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{Input, Output, OutputReference, Transaction}
use contracts_library/authorization.{is_authorized}

pub const token = "KadoVault"

pub const floor = 3_500_000

pub const price = 3_000_000

pub type Window {
  start: Int,
  end: Int,
}

pub type Permit {
  merchant: VerificationKeyHash,
  recipient: Address,
  policy: PolicyId,
  amount: Int,
  windows: List<Window>,
  next: Int,
  revoked: Bool,
}

pub type Pool {
  owner: VerificationKeyHash,
  floor: Int,
  permits: List<Permit>,
}

pub type Pending {
  owner: VerificationKeyHash,
  merchant: VerificationKeyHash,
  recipient: Address,
  source: OutputReference,
  permit_index: Int,
  period_index: Int,
  start: Int,
  end: Int,
  amount: Int,
}

pub fn signed_by(tx: Transaction, key: VerificationKeyHash) -> Bool {
  is_authorized(VerificationKey(key), tx.extra_signatories, tx.withdrawals)
}

pub fn script_inputs(tx: Transaction) -> List<Input> {
  list.filter(
    tx.inputs,
    fn(input) {
      when input.output.address.payment_credential is {
        Script(_) -> True
        VerificationKey(_) -> False
      }
    },
  )
}

pub fn owner_paid(
  output: Output,
  owner: VerificationKeyHash,
  amount: Int,
) -> Bool {
  output.address.payment_credential == VerificationKey(owner) && output.value == assets.from_lovelace(
    amount,
  )
}

pub fn within(range: Interval, start: Int, end: Int) -> Bool {
  expect Finite(_) = range.lower_bound.bound_type
  expect Finite(_) = range.upper_bound.bound_type
  and {
    !interval.is_empty(range),
    interval.is_entirely_after(range, start - 1),
    interval.is_entirely_before(range, end),
  }
}

pub fn at_or_after(range: Interval, end: Int) -> Bool {
  expect Finite(_) = range.lower_bound.bound_type
  !interval.is_empty(range) && interval.is_entirely_after(range, end - 1)
}
