use aiken/interval.{Interval}
use cardano/address
use cardano/assets
use cardano/transaction.{Input, NoDatum, Output, OutputReference, Transaction}
use committed.{Collect, Committed, Reclaim}

const owner = #"11111111111111111111111111111111111111111111111111111111"

const operator = #"22222222222222222222222222222222222222222222222222222222"

const attestor = #"33333333333333333333333333333333333333333333333333333333"

const script = #"44444444444444444444444444444444444444444444444444444444"

const digest =
  #"5555555555555555555555555555555555555555555555555555555555555555"

const terms =
  Committed {
    owner,
    operator,
    attestor,
    mandate: digest,
    start: 1000,
    deadline: 3000,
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
    extra_signatories: [operator, attestor],
  }
}

fn accepts(tx: Transaction) -> Bool {
  committed.committed.spend(Some(terms), Collect, own, tx)
}

fn reclaim(range: Interval, signers: List<ByteArray>) -> Bool {
  let tx = Transaction {
    ..valid(),
    validity_range: range,
    extra_signatories: signers,
  }
  committed.committed.spend(Some(terms), Reclaim, own, tx)
}

test dual_signature_covers_exact_half_open_cycle() {
  accepts(valid())
}

test operator_alone_cannot_collect() {
  !accepts(Transaction { ..valid(), extra_signatories: [operator] })
}

test owner_cannot_replace_operator() {
  !accepts(Transaction { ..valid(), extra_signatories: [owner, attestor] })
}

test owner_cannot_replace_attestor() {
  !accepts(Transaction { ..valid(), extra_signatories: [owner, operator] })
}

test operator_must_not_attest_own_collection() {
  let conflict = Committed { ..terms, attestor: operator }
  !committed.committed.spend(Some(conflict), Collect, own, valid())
}

test owner_must_not_be_operator() {
  let conflict = Committed { ..terms, owner: operator }
  !committed.committed.spend(Some(conflict), Collect, own, valid())
}

test owner_must_not_be_attestor() {
  let conflict = Committed { ..terms, owner: attestor }
  !committed.committed.spend(Some(conflict), Collect, own, valid())
}

test lower_bound_too_early() {
  !accepts(Transaction { ..valid(), validity_range: window(999, 3000) })
}

test upper_bound_too_late() {
  !accepts(Transaction { ..valid(), validity_range: window(1000, 3001) })
}

test upper_bound_at_deadline_must_be_exclusive() {
  !accepts(
    Transaction { ..valid(), validity_range: interval.between(1000, 3000) },
  )
}

test collect_after_deadline_is_impossible() {
  !accepts(Transaction { ..valid(), validity_range: window(3000, 3001) })
}

test open_collect_window_not_allowed() {
  !accepts(Transaction { ..valid(), validity_range: interval.after(1000) })
}

test empty_collect_window_not_allowed() {
  !accepts(Transaction { ..valid(), validity_range: window(2000, 2000) })
}

test cannot_reuse_operator_payment() fail {
  let other = Input {
    ..locked(),
    output_reference: OutputReference { ..own, output_index: 1 },
  }
  accepts(Transaction { ..valid(), inputs: [locked(), other] })
}

test correct_reference_required() {
  let other = OutputReference { ..own, output_index: 1 }
  !committed.committed.spend(Some(terms), Collect, other, valid())
}

test fixed_input_amount_required() {
  let over = Output {
    ..locked().output,
    value: assets.from_lovelace(5_000_001),
  }
  !accepts(
    Transaction { ..valid(), inputs: [Input { ..locked(), output: over }] },
  )
}

test additional_token_in_reserve_rejected() {
  let mixed = Output {
    ..locked().output,
    value: assets.add(locked().output.value, script, #"01", 1),
  }
  !accepts(
    Transaction { ..valid(), inputs: [Input { ..locked(), output: mixed }] },
  )
}

test payout_cannot_move_to_attestor() {
  let redirect = Output {
    ..payment(),
    address: address.from_verification_key(attestor),
  }
  !accepts(Transaction { ..valid(), outputs: [redirect] })
}

test payout_must_be_enterprise_address() {
  let delegated = address.with_delegation_key(payment().address, owner)
  !accepts(
    Transaction {
      ..valid(),
      outputs: [Output { ..payment(), address: delegated }],
    },
  )
}

test fee_cannot_reduce_payout() {
  let net = Output { ..payment(), value: assets.from_lovelace(4_999_999) }
  !accepts(Transaction { ..valid(), outputs: [net] })
}

test mandate_must_be_32_bytes() {
  let invalid = Committed { ..terms, mandate: #"00" }
  !committed.committed.spend(Some(invalid), Collect, own, valid())
}

test owner_cannot_reclaim_early_even_with_all_signatures() {
  !reclaim(window(2999, 3100), [owner, operator, attestor])
}

test owner_can_reclaim_exactly_at_deadline() {
  reclaim(interval.after(3000), [owner])
}

test owner_can_reclaim_later() {
  reclaim(window(3001, 3200), [owner])
}

test reclaim_without_lower_bound_rejected() fail {
  reclaim(interval.before(5000), [owner])
}

test joint_operator_and_attestor_cannot_reclaim() {
  !reclaim(interval.after(3000), [operator, attestor])
}

test no_signer_cannot_reclaim() {
  !reclaim(interval.after(3000), [])
}

test missing_datum_has_no_reclaim_path() fail {
  let tx = Transaction {
    ..valid(),
    validity_range: interval.after(3000),
    extra_signatories: [owner],
  }
  committed.committed.spend(None, Reclaim, own, tx)
}
