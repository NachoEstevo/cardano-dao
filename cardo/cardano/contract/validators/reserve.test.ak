use aiken/interval.{Interval}
use cardano/address
use cardano/assets
use cardano/transaction.{Input, NoDatum, Output, OutputReference, Transaction}
use reserve.{Collect, Reclaim, Reserve}

const owner = #"11111111111111111111111111111111111111111111111111111111"

const operator = #"22222222222222222222222222222222222222222222222222222222"

const digest =
  #"3333333333333333333333333333333333333333333333333333333333333333"

const script = #"44444444444444444444444444444444444444444444444444444444"

const terms =
  Reserve {
    owner,
    operator,
    mandate: digest,
    start: 1000,
    end: 3000,
    amount: 5_000_000,
  }

const own = OutputReference { transaction_id: digest, output_index: 0 }

fn window(start: Int, end: Int) -> Interval {
  Interval {
    lower_bound: interval.after(start).lower_bound,
    upper_bound: interval.entirely_before(end).upper_bound,
  }
}

fn payment() -> Output {
  Output {
    address: address.from_verification_key(operator),
    value: assets.from_lovelace(terms.amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn locked() -> Input {
  Input {
    output_reference: own,
    output: Output { ..payment(), address: address.from_script(script) },
  }
}

fn valid() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [locked()],
    outputs: [payment()],
    validity_range: window(1000, 3000),
    extra_signatories: [operator],
  }
}

fn accepts(tx: Transaction) -> Bool {
  reserve.reserve.spend(Some(terms), Collect, own, tx)
}

test exact_half_open_cycle() {
  accepts(valid())
}

test inside_cycle_with_separate_fee_input_and_change() {
  let fee_input = Input {
    output_reference: OutputReference { ..own, output_index: 1 },
    output: payment(),
  }
  let change = Output { ..payment(), value: assets.from_lovelace(4_700_000) }
  accepts(
    Transaction {
      ..valid(),
      inputs: [fee_input, locked()],
      outputs: [change, payment()],
      fee: 300_000,
      validity_range: window(1500, 2500),
    },
  )
}

test collect_requires_operator_not_owner() {
  !accepts(Transaction { ..valid(), extra_signatories: [owner] })
}

test early_by_one_millisecond() {
  !accepts(Transaction { ..valid(), validity_range: window(999, 2500) })
}

test late_by_one_millisecond() {
  !accepts(Transaction { ..valid(), validity_range: window(1500, 3001) })
}

test expired_at_boundary() {
  !accepts(Transaction { ..valid(), validity_range: window(3000, 4000) })
}

test inclusive_end_rejected() {
  !accepts(
    Transaction { ..valid(), validity_range: interval.between(1000, 3000) },
  )
}

test unbounded_lower_rejected() {
  !accepts(Transaction { ..valid(), validity_range: interval.before(2500) })
}

test unbounded_upper_rejected() {
  !accepts(Transaction { ..valid(), validity_range: interval.after(1100) })
}

test empty_interval_rejected() {
  !accepts(Transaction { ..valid(), validity_range: window(1500, 1500) })
}

test second_script_input_cannot_share_payment() fail {
  let other = Input {
    ..locked(),
    output_reference: OutputReference { ..own, output_index: 1 },
  }
  accepts(Transaction { ..valid(), inputs: [locked(), other] })
}

test reference_must_match() {
  let other = OutputReference { ..own, output_index: 1 }
  !reserve.reserve.spend(Some(terms), Collect, other, valid())
}

test misfunded_input_rejected() {
  let lower = Output {
    ..locked().output,
    value: assets.from_lovelace(4_999_999),
  }
  !accepts(
    Transaction { ..valid(), inputs: [Input { ..locked(), output: lower }] },
  )
}

test non_ada_input_rejected() {
  let tokens = assets.add(locked().output.value, script, #"01", 1)
  let mixed = Output { ..locked().output, value: tokens }
  !accepts(
    Transaction { ..valid(), inputs: [Input { ..locked(), output: mixed }] },
  )
}

test cannot_deduct_fees_from_reserve() {
  let lower = Output { ..payment(), value: assets.from_lovelace(4_999_999) }
  !accepts(Transaction { ..valid(), outputs: [lower] })
}

test wrong_recipient_rejected() {
  let redirect = Output {
    ..payment(),
    address: address.from_verification_key(owner),
  }
  !accepts(Transaction { ..valid(), outputs: [redirect] })
}

test stake_credential_on_recipient_rejected() {
  let delegated = address.with_delegation_key(payment().address, owner)
  !accepts(
    Transaction {
      ..valid(),
      outputs: [Output { ..payment(), address: delegated }],
    },
  )
}

test short_mandate_rejected() {
  let invalid = Reserve { ..terms, mandate: #"01" }
  !reserve.reserve.spend(Some(invalid), Collect, own, valid())
}

test operator_cannot_reclaim() {
  !reserve.reserve.spend(Some(terms), Reclaim, own, valid())
}

test owner_reclaims_before_cycle() {
  let tx = Transaction {
    ..valid(),
    extra_signatories: [owner],
    validity_range: window(1, 900),
  }
  reserve.reserve.spend(Some(terms), Reclaim, own, tx)
}

test owner_reclaims_after_expiry_despite_invalid_terms() {
  let tx = Transaction {
    ..valid(),
    extra_signatories: [owner],
    validity_range: window(4000, 5000),
  }
  let invalid = Reserve { ..terms, mandate: #"", amount: 0, end: terms.start }
  reserve.reserve.spend(Some(invalid), Reclaim, own, tx)
}

test missing_datum_rejected_even_with_owner() fail {
  let tx = Transaction { ..valid(), extra_signatories: [owner] }
  reserve.reserve.spend(None, Reclaim, own, tx)
}
