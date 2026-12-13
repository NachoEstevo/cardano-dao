use aiken/interval.{Interval}
use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/settings/types.{SettingsDatum}
use cycle.{Collect, Cycle, Reclaim}

const owner = #"11111111111111111111111111111111111111111111111111111111"

const merchant = #"22222222222222222222222222222222222222222222222222222222"

const script = #"33333333333333333333333333333333333333333333333333333333"

const policy = #"44444444444444444444444444444444444444444444444444444444"

const transaction_id =
  #"5555555555555555555555555555555555555555555555555555555555555555"

const terms =
  Cycle {
    owner,
    merchant,
    policy,
    amount: 5_000_000,
    start: 120_000,
    end: 240_000,
  }

const own = OutputReference { transaction_id, output_index: 0 }

fn window(start: Int, end: Int) -> Interval {
  Interval {
    lower_bound: interval.after(start).lower_bound,
    upper_bound: interval.entirely_before(end).upper_bound,
  }
}

fn payment() -> Output {
  Output {
    address: address.from_verification_key(merchant),
    value: assets.from_lovelace(5_000_000),
    datum: NoDatum,
    reference_script: None,
  }
}

fn locked() -> Input {
  Input {
    output_reference: own,
    output: Output {
      ..payment(),
      address: address.from_script(script),
      datum: InlineDatum(terms),
    },
  }
}

fn offer_ref(settings: SettingsDatum) -> Input {
  Input {
    output_reference: OutputReference { transaction_id, output_index: 1 },
    output: Output {
      address: address.from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, "KadoOffer", 1),
      datum: InlineDatum(settings),
      reference_script: None,
    },
  }
}

fn settings() -> SettingsDatum {
  SettingsDatum { current: 5_000_000, next: None, next_apply: None }
}

fn valid() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [locked()],
    reference_inputs: [offer_ref(settings())],
    outputs: [payment()],
    validity_range: window(terms.start, terms.end),
    extra_signatories: [merchant],
  }
}

fn collect(tx: Transaction) -> Bool {
  cycle.cycle.spend(Some(terms), Collect, own, tx)
}

fn collect_with_offer(offer_input: Input) -> Bool {
  collect(Transaction { ..valid(), reference_inputs: [offer_input] })
}

fn reclaim(range: Interval, signers: List<ByteArray>) -> Bool {
  let refund = Output {
    ..payment(),
    address: address.from_verification_key(owner),
  }
  cycle.cycle.spend(
    Some(terms),
    Reclaim,
    own,
    Transaction {
      ..transaction.placeholder,
      inputs: [locked()],
      outputs: [refund],
      validity_range: range,
      extra_signatories: signers,
    },
  )
}

test merchant_collects_during_exact_half_open_cycle() {
  collect(valid())
}

test fee_can_be_paid_from_a_key_input() {
  let funding = Output {
    ..payment(),
    address: address.from_verification_key(owner),
    value: assets.from_lovelace(2_000_000),
  }
  let funding_input = Input {
    output_reference: OutputReference { transaction_id, output_index: 2 },
    output: funding,
  }
  let change = Output { ..funding, value: assets.from_lovelace(1_700_000) }
  collect(
    Transaction {
      ..valid(),
      inputs: [locked(), funding_input],
      outputs: [change, payment()],
      fee: 300_000,
      extra_signatories: [merchant, owner],
    },
  )
}

test collect_requires_merchant_signature() {
  !collect(Transaction { ..valid(), extra_signatories: [owner] })
}

test merchant_and_owner_must_differ() {
  let same_owner = Cycle { ..terms, owner: merchant }
  let input = locked()
  let output = Output { ..input.output, datum: InlineDatum(same_owner) }
  let tx = Transaction { ..valid(), inputs: [Input { ..input, output }] }
  !cycle.cycle.spend(Some(same_owner), Collect, own, tx)
}

test collect_rejects_ranges_earlier_than_start() {
  !collect(
    Transaction {
      ..valid(),
      validity_range: window(terms.start - 1, terms.end),
    },
  )
}

test collect_rejects_inclusive_end() {
  !collect(
    Transaction {
      ..valid(),
      validity_range: interval.between(terms.start, terms.end),
    },
  )
}

test collect_rejects_an_empty_range() {
  !collect(
    Transaction {
      ..valid(),
      validity_range: window(terms.start + 1, terms.start + 1),
    },
  )
}

test collect_rejects_unbounded_ranges() {
  and {
    !collect(
      Transaction {
        ..valid(),
        validity_range: interval.entirely_before(terms.end),
      },
    ),
    !collect(
      Transaction { ..valid(), validity_range: interval.after(terms.start) },
    ),
  }
}

test two_cycle_inputs_cannot_share_one_payment() fail {
  let second = Input {
    ..locked(),
    output_reference: OutputReference { transaction_id, output_index: 2 },
  }
  let change = Output {
    ..payment(),
    address: address.from_verification_key(owner),
  }
  collect(
    Transaction {
      ..valid(),
      inputs: [locked(), second],
      outputs: [payment(), change],
    },
  )
}

test collect_rejects_a_different_spend_reference() {
  let unrelated = OutputReference { transaction_id, output_index: 2 }
  !cycle.cycle.spend(Some(terms), Collect, unrelated, valid())
}

test collect_rejects_incorrect_reserve_value() {
  let input = locked()
  let output = Output { ..input.output, value: assets.from_lovelace(4_999_999) }
  !collect(Transaction { ..valid(), inputs: [Input { ..input, output }] })
}

test collect_requires_full_payment_to_merchant() {
  let short_payment = Output {
    ..payment(),
    value: assets.from_lovelace(4_999_999),
  }
  let owner_payment = Output {
    ..payment(),
    address: address.from_verification_key(owner),
  }
  and {
    !collect(Transaction { ..valid(), outputs: [short_payment] }),
    !collect(Transaction { ..valid(), outputs: [owner_payment] }),
  }
}

test collect_requires_offer_reference() fail {
  collect(Transaction { ..valid(), reference_inputs: [] })
}

test collect_rejects_offer_token_held_at_wrong_address() fail {
  let offer_input = offer_ref(settings())
  let output = Output {
    ..offer_input.output,
    address: address.from_script(script),
  }
  collect_with_offer(Input { ..offer_input, output })
}

test collect_rejects_wrong_offer_token_name() fail {
  let offer_input = offer_ref(settings())
  let output = Output {
    ..offer_input.output,
    value: assets.from_lovelace(2_000_000)
      |> assets.add(policy, "OtherOffer", 1),
  }
  collect_with_offer(Input { ..offer_input, output })
}

test collect_rejects_wrong_offer_token_policy() fail {
  let offer_input = offer_ref(settings())
  let output = Output {
    ..offer_input.output,
    value: assets.from_lovelace(2_000_000) |> assets.add(script, "KadoOffer", 1),
  }
  collect_with_offer(Input { ..offer_input, output })
}

test collect_requires_inline_offer_datum() fail {
  let offer_input = offer_ref(settings())
  let output = Output { ..offer_input.output, datum: NoDatum }
  collect_with_offer(Input { ..offer_input, output })
}

test collect_rejects_invalid_offer_datum() fail {
  let offer_input = offer_ref(settings())
  let output = Output { ..offer_input.output, datum: InlineDatum(5_000_000) }
  collect_with_offer(Input { ..offer_input, output })
}

test collect_rejects_non_integer_current_price() fail {
  let invalid_settings = SettingsDatum { ..settings(), current: #"05" }
  collect_with_offer(offer_ref(invalid_settings))
}

test pending_price_change_preserves_current_price() {
  let proposed: Data = 7_000_000
  let pending = SettingsDatum {
    current: 5_000_000,
    next: Some(proposed),
    next_apply: Some(60_000),
  }
  collect_with_offer(offer_ref(pending))
}

test proposed_price_cannot_replace_current_price_without_apply() {
  let proposed: Data = 5_000_000
  let pending = SettingsDatum {
    current: 7_000_000,
    next: Some(proposed),
    next_apply: Some(60_000),
  }
  !collect_with_offer(offer_ref(pending))
}

test owner_reclaims_before_start_without_offer() {
  reclaim(interval.entirely_before(terms.start), [owner])
}

test owner_reclaims_from_exact_end_without_offer() {
  reclaim(interval.after(terms.end), [owner])
}

test reclaim_rejects_missing_owner_signature() {
  !reclaim(interval.after(terms.end), [merchant])
}

test owner_cannot_reclaim_when_range_overlaps_cycle() {
  and {
    !reclaim(window(terms.start, terms.end), [owner]),
    !reclaim(window(terms.start - 1, terms.start + 1), [owner]),
    !reclaim(window(terms.end - 1, terms.end + 1), [owner]),
  }
}
