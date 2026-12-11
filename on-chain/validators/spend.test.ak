use aiken/builtin.{blake2b_256, replicate_byte, serialise_data}
use aiken/collection/list
use aiken/interval
use campaign
use campaign/fixtures.{Case} as f
use campaign/types.{
  Campaign, Close, Milestone, Position, ProtocolSettings, Rules, Terms,
}
use cardano/address.{
  Address, Inline, Pointer, VerificationKey, from_script, from_verification_key,
  with_delegation_script,
}
use cardano/assets
use cardano/transaction.{DatumHash, Input, NoDatum, Output, Transaction}

fn run(c: Case) -> Bool {
  campaign.campaign.spend(
    f.settings_policy,
    f.settings_token,
    Some(c.state),
    c.action,
    f.ref(1),
    c.tx,
  )
}

fn closing(c: Case) -> Bool {
  run(c) && campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Close,
    f.policy,
    c.tx,
  )
}

fn own(c: Case, change: fn(Output) -> Output) -> Case {
  expect [i, ..rest] = c.tx.inputs
  f.with_tx(
    c,
    Transaction {
      ..c.tx,
      inputs: [Input { ..i, output: change(i.output) }, ..rest],
    },
  )
}

fn other_input(c: Case, out: Output) -> Case {
  f.with_tx(
    c,
    Transaction {
      ..c.tx,
      inputs: [Input { output_reference: f.ref(8), output: out }, ..c.tx.inputs],
    },
  )
}

fn funding(units: Int, bought: Int) -> Case {
  let state = example_positions([f.position(6, bought)])
  f.contribute(
    state,
    f.wallet(7),
    units,
    [f.position(6, bought), f.position(7, units)],
  )
}

fn example_positions(ps: List<Position>) -> Campaign {
  Campaign { ..f.empty(f.terms()), positions: ps }
}

fn address_case(who: Address) -> Case {
  f.contribute(
    f.empty(f.terms()),
    who,
    2,
    [Position { refund_to: who, units: 2 }],
  )
}

fn fee_case(gross: Int, bps: Int, charged: Int) -> Case {
  let t = Terms {
    ..f.terms(),
    goal: 1,
    minimum: 1,
    fee: bps,
    milestones: [Milestone { deadline: f.first_deadline, unit_price: gross }],
  }
  f.pay(
    Campaign { ..f.empty(t), positions: [f.position(6, 1)] },
    f.note,
    gross - charged,
    charged,
  )
}

fn stage(paid: Int) -> Campaign {
  let t = Terms {
    ..f.terms(),
    goal: 10,
    minimum: 1,
    fee: 0,
    milestones: list.map(
      list.range(1, 4),
      fn(i) {
        Milestone { deadline: f.funding + 1000 * i, unit_price: 2 * f.ada }
      },
    ),
  }
  Campaign {
    terms: t,
    positions: [f.position(6, 10)],
    evidence: list.map(list.range(1, paid), f.key),
  }
}

fn pay_at(paid: Int, delta: Int) -> Bool {
  let at = f.funding + 1000 * ( paid + 1 ) + delta
  run(
    f.at_time(
      f.pay(stage(paid), f.note, 20 * f.ada, 0),
      interval.entirely_before(at),
    ),
  )
}

fn refund_at(paid: Int, delta: Int) -> Bool {
  let at = f.funding + 1000 * ( paid + 1 ) + delta
  closing(
    f.refund(
      stage(paid),
      [f.payout(f.wallet(6), ( 4 - paid ) * 20 * f.ada)],
      at,
    ),
  )
}

fn moved(c: Case, from: Int, to: Int) -> Case {
  let outs = c.tx.outputs
  let swapped = list.indexed_map(
    outs,
    fn(i, o) {
      if i == from {
        list.expect_at(outs, to)
      } else if i == to {
        list.expect_at(outs, from)
      } else {
        o
      }
    },
  )
  f.with_tx(c, Transaction { ..c.tx, outputs: swapped })
}

fn drop_output(c: Case, ix: Int) -> Case {
  f.with_tx(
    c,
    Transaction {
      ..c.tx,
      outputs: list.concat(
        list.take(c.tx.outputs, ix),
        list.drop(c.tx.outputs, ix + 1),
      ),
    },
  )
}

fn top_up_from_change(c: Case, index: Int) -> Case {
  let change = list.length(c.tx.outputs) - 1
  c
    |> f.at_output(index, f.adjust(_, 1))
    |> f.at_output(change, f.adjust(_, -1))
}

test spend_finds_its_own_reference_after_key_inputs() {
  let c = f.purchase()
  run(f.with_tx(c, Transaction { ..c.tx, inputs: list.reverse(c.tx.inputs) }))
}

test spend_fails_for_an_absent_own_reference() fail {
  let c = f.purchase()
  campaign.campaign.spend(
    f.settings_policy,
    f.settings_token,
    Some(c.state),
    c.action,
    f.ref(9),
    c.tx,
  )
}

test spend_fails_without_a_datum() fail {
  let c = f.purchase()
  campaign.campaign.spend(
    f.settings_policy,
    f.settings_token,
    None,
    c.action,
    f.ref(1),
    c.tx,
  )
}

test spend_fails_with_a_key_payment_credential() fail {
  run(own(f.purchase(), fn(o) { Output { ..o, address: f.wallet(6) } }))
}

test spend_fails_with_a_staked_campaign() fail {
  run(
    own(
      f.purchase(),
      fn(o) {
        Output { ..o, address: with_delegation_script(o.address, f.key(2)) }
      },
    ),
  )
}

test spend_fails_with_a_tokenless_reference_script_output() fail {
  run(
    own(
      f.purchase(),
      fn(o) {
        Output {
          ..o,
          value: assets.add(o.value, f.policy, f.name, -1),
          reference_script: Some(f.policy),
        }
      },
    ),
  )
}

test spend_fails_with_a_tokenless_input() fail {
  run(
    own(
      f.purchase(),
      fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, -1) } },
    ),
  )
}

test spend_fails_with_two_tokens() fail {
  run(
    own(
      f.purchase(),
      fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, 1) } },
    ),
  )
}

test spend_fails_with_two_names_of_the_same_policy() fail {
  run(
    own(
      f.purchase(),
      fn(o) { Output { ..o, value: assets.add(o.value, f.policy, "other", 1) } },
    ),
  )
}

test spend_fails_with_a_foreign_asset() fail {
  run(own(f.purchase(), f.foreign))
}

test contribute_fails_when_only_the_input_token_is_forged() fail {
  let c = f.purchase()
  run(
    own(
      c,
      fn(o) {
        Output {
          ..o,
          value: o.value
            |> assets.add(f.policy, f.name, -1)
            |> assets.add(f.settings_policy, f.name, 1),
        }
      },
    ),
  )
}

test refund_fails_when_only_the_input_token_is_forged() fail {
  let c = f.cancelled()
  let forged = own(
    c,
    fn(o) {
      Output {
        ..o,
        value: assets.from_lovelace(assets.lovelace_of(o.value))
          |> assets.add(f.settings_policy, f.name, 1),
      }
    },
  )
  run(forged)
}

fn with_second_campaign(c: Case) -> Case {
  let second = list.expect_head(c.tx.inputs).output
  let value = second.value
    |> assets.add(f.policy, f.name, -1)
    |> assets.add(f.policy, blake2b_256(serialise_data(f.ref(9))), 1)
  other_input(c, Output { ..second, value })
}

test contribute_fails_with_two_campaigns() fail {
  run(with_second_campaign(f.purchase()))
}

test pay_fails_with_two_campaigns() fail {
  run(with_second_campaign(f.payment()))
}

test refund_fails_with_two_campaigns() fail {
  run(with_second_campaign(f.cancelled()))
}

test pay_fails_with_an_unrelated_script_input() fail {
  run(
    other_input(
      f.payment(),
      f.payout(from_script(f.settings_policy), 5 * f.ada),
    ),
  )
}

fn with_closed_settings(c: Case) -> Case {
  let settings = f.settings(
    ProtocolSettings { rules: Rules { ..f.rules(), open: False, fee: 500 } },
    None,
  )
  f.with_tx(
    c,
    Transaction {
      ..c.tx,
      reference_inputs: [settings, ..c.tx.reference_inputs],
    },
  )
}

test contribute_ignores_closed_settings() {
  run(with_closed_settings(f.purchase()))
}

test pay_ignores_closed_settings() {
  run(with_closed_settings(f.payment()))
}

test refund_ignores_closed_settings() {
  closing(with_closed_settings(f.cancelled()))
}

test contribute_ends_one_ms_before_funding_deadline() {
  run(f.at_time(f.purchase(), interval.entirely_before(f.funding - 1)))
}

test contribute_ends_at_funding_deadline() {
  run(f.at_time(f.purchase(), interval.entirely_before(f.funding)))
}

test contribute_fails_one_ms_after_funding_deadline() fail {
  run(f.at_time(f.purchase(), interval.entirely_before(f.funding + 1)))
}

test contribute_fails_without_an_end() fail {
  run(f.at_time(f.purchase(), interval.after(f.funding - 1)))
}

test contribute_fails_with_an_inclusive_end_at_the_deadline() fail {
  run(f.at_time(f.purchase(), interval.before(f.funding)))
}

test contribute_fails_without_the_refund_key_signature() fail {
  run(f.signed(f.purchase(), [f.key(2)]))
}

test contribute_fails_with_a_script_payment_key() fail {
  run(address_case(from_script(f.key(6))))
}

test contribute_fails_with_a_short_payment_key() fail {
  run(address_case(from_verification_key(#"00")))
}

test contribute_fails_with_a_long_payment_key() fail {
  run(address_case(from_verification_key(replicate_byte(29, 2))))
}

test contribute_fails_with_a_pointer() fail {
  run(
    address_case(
      Address {
        ..f.wallet(6),
        stake_credential: Some(
          Pointer { slot_number: 0, transaction_index: 0, certificate_index: 0 },
        ),
      },
    ),
  )
}

test contribute_fails_with_a_short_stake_key() fail {
  run(
    address_case(
      Address {
        ..f.wallet(6),
        stake_credential: Some(Inline(VerificationKey(#"ab"))),
      },
    ),
  )
}

test contribute_fails_with_a_long_stake_script() fail {
  run(address_case(with_delegation_script(f.wallet(6), replicate_byte(29, 1))))
}

test contribute_accepts_a_script_stake_credential() {
  run(address_case(with_delegation_script(f.wallet(6), f.key(99))))
}

test contribute_accepts_an_enterprise_address() {
  run(address_case(from_verification_key(f.key(6))))
}

test contribute_buys_the_exact_minimum() {
  run(funding(2, 90))
}

test contribute_buys_one_above_the_minimum() {
  run(funding(3, 90))
}

test contribute_fails_one_below_the_minimum() fail {
  run(funding(1, 90))
}

test contribute_buys_one_less_than_left() {
  run(funding(9, 90))
}

test contribute_buys_every_remaining_unit() {
  run(funding(10, 90))
}

test contribute_fails_one_above_left() fail {
  run(funding(11, 90))
}

test contribute_buys_the_final_subminimum_unit() {
  run(funding(1, 99))
}

test contribute_fails_with_zero_units_at_sellout() fail {
  run(funding(0, 100))
}

test contribute_fails_with_negative_units() fail {
  run(funding(-1, 90))
}

test contribute_fails_after_sellout() fail {
  run(funding(1, 100))
}

test contribute_fails_for_a_subminimum_top_up() fail {
  let s = example_positions([f.position(6, 25)])
  run(f.contribute(s, f.wallet(6), 1, [f.position(6, 26)]))
}

test contribute_credits_an_existing_position_in_place() {
  let s = example_positions(
    [f.position(6, 2), f.position(7, 3), f.position(8, 4)],
  )
  run(
    f.contribute(
      s,
      f.wallet(7),
      5,
      [f.position(6, 2), f.position(7, 8), f.position(8, 4)],
    ),
  )
}

test contribute_fails_when_an_existing_address_is_appended_twice() fail {
  let s = example_positions([f.position(6, 2)])
  run(f.contribute(s, f.wallet(6), 3, [f.position(6, 2), f.position(6, 3)]))
}

test contribute_appends_a_new_stake_address_for_the_same_payment_key() {
  let who = from_verification_key(f.key(6))
  let s = example_positions([f.position(6, 2)])
  run(
    f.contribute(
      s,
      who,
      3,
      [f.position(6, 2), Position { refund_to: who, units: 3 }],
    ),
  )
}

test contribute_fails_when_a_new_position_is_prepended() fail {
  run(
    f.contribute(
      example_positions([f.position(6, 2)]),
      f.wallet(7),
      3,
      [f.position(7, 3), f.position(6, 2)],
    ),
  )
}

test contribute_fails_with_a_foreign_asset() fail {
  run(f.at_output(f.purchase(), 0, f.foreign))
}

test contribute_fails_with_a_reference_script() fail {
  run(f.at_output(f.purchase(), 0, f.with_script))
}

test contribute_fails_with_a_missing_token() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, -1) } },
    ),
  )
}

test contribute_fails_with_a_different_token_name() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      fn(o) {
        Output {
          ..o,
          value: o.value
            |> assets.add(f.policy, f.name, -1)
            |> assets.add(f.policy, "new", 1),
        }
      },
    ),
  )
}

test contribute_fails_with_a_stake_credential() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      fn(o) {
        Output { ..o, address: with_delegation_script(o.address, f.key(9)) }
      },
    ),
  )
}

test contribute_fails_with_a_different_script() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      fn(o) { Output { ..o, address: from_script(f.settings_policy) } },
    ),
  )
}

test contribute_fails_with_no_datum() fail {
  run(f.at_output(f.purchase(), 0, fn(o) { Output { ..o, datum: NoDatum } }))
}

test contribute_fails_with_a_datum_hash() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      fn(o) { Output { ..o, datum: DatumHash(f.ref(0).transaction_id) } },
    ),
  )
}

test contribute_fails_with_changed_terms() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      f.with_state(_, fn(s) {
        Campaign { ..s, terms: Terms { ..s.terms, quorum: 1 } }
      }),
    ),
  )
}

test contribute_fails_with_added_evidence() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      f.with_state(_, fn(s) { Campaign { ..s, evidence: [f.note] } }),
    ),
  )
}

test contribute_fails_with_an_extra_position_unit() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      f.with_state(_, fn(s) { Campaign { ..s, positions: [f.position(6, 26)] } }),
    ),
  )
}

test contribute_fails_with_a_different_refund_address() fail {
  run(
    f.at_output(
      f.purchase(),
      0,
      f.with_state(_, fn(s) { Campaign { ..s, positions: [f.position(7, 25)] } }),
    ),
  )
}

test contribute_fails_with_one_lovelace_missing() fail {
  run(f.at_output(f.purchase(), 0, f.adjust(_, -1)))
}

test contribute_fails_with_one_extra_lovelace() fail {
  run(f.at_output(f.purchase(), 0, f.adjust(_, 1)))
}

test contribute_fails_with_campaign_at_output_one() fail {
  run(moved(f.purchase(), 0, 1))
}

test contribute_fails_with_a_foreign_mint() fail {
  run(
    f.with_mint(f.purchase(), assets.from_asset(f.settings_policy, f.name, 1)),
  )
}

test contribute_fails_with_a_burn() fail {
  run(f.with_mint(f.purchase(), assets.from_asset(f.policy, f.name, -1)))
}

test pay_releases_the_first_milestone_before_funding_closes() {
  run(f.at_time(f.payment(), interval.entirely_before(f.funding - 1000)))
}

test pay_fails_one_unit_short_of_sellout() fail {
  run(f.pay(f.example(74, []), f.note, 294 * f.ada, 6 * f.ada))
}

test pay_accepts_each_milestone_through_its_deadline() {
  list.all(list.range(0, 3), fn(paid) { pay_at(paid, -1) && pay_at(paid, 0) })
}

test refund_is_due_from_each_milestone_deadline() {
  list.all(
    list.range(0, 3),
    fn(paid) { refund_at(paid, 0) && refund_at(paid, 1) },
  )
}

test refund_1_fails_one_ms_before_its_deadline() fail {
  refund_at(0, -1)
}

test pay_1_fails_one_ms_after_its_deadline() fail {
  pay_at(0, 1)
}

test refund_2_fails_one_ms_before_its_deadline() fail {
  refund_at(1, -1)
}

test pay_2_fails_one_ms_after_its_deadline() fail {
  pay_at(1, 1)
}

test refund_3_fails_one_ms_before_its_deadline() fail {
  refund_at(2, -1)
}

test pay_3_fails_one_ms_after_its_deadline() fail {
  pay_at(2, 1)
}

test refund_4_fails_one_ms_before_its_deadline() fail {
  refund_at(3, -1)
}

test pay_4_fails_one_ms_after_its_deadline() fail {
  pay_at(3, 1)
}

test pay_fails_without_an_end() fail {
  run(f.at_time(f.payment(), interval.everything))
}

test pay_fails_with_one_approver_of_two() fail {
  run(f.signed(f.payment(), [f.key(3)]))
}

test pay_fails_when_one_approver_is_listed_twice() fail {
  run(f.signed(f.payment(), [f.key(3), f.key(3)]))
}

test pay_fails_with_an_unlisted_second_signer() fail {
  run(f.signed(f.payment(), [f.key(3), f.key(6)]))
}

test pay_accepts_any_quorum_of_the_listed_approvers() {
  let s = f.example(75, [])
  let c = f.pay(
    Campaign {
      ..s,
      terms: Terms { ..s.terms, approvers: [f.key(3), f.key(4), f.key(5)] },
    },
    f.note,
    294 * f.ada,
    6 * f.ada,
  )
  run(f.signed(c, [f.key(5), f.key(3)]))
}

test pay_fails_with_evidence_of_0_bytes() fail {
  run(f.pay(f.example(75, []), replicate_byte(0, 255), 294 * f.ada, 6 * f.ada))
}

test pay_accepts_evidence_of_1_bytes() {
  run(f.pay(f.example(75, []), replicate_byte(1, 255), 294 * f.ada, 6 * f.ada))
}

test pay_accepts_evidence_of_128_bytes() {
  run(
    f.pay(f.example(75, []), replicate_byte(128, 255), 294 * f.ada, 6 * f.ada),
  )
}

test pay_fails_with_evidence_of_129_bytes() fail {
  run(
    f.pay(f.example(75, []), replicate_byte(129, 255), 294 * f.ada, 6 * f.ada),
  )
}

test pay_fails_with_previous_evidence_even_at_close() fail {
  run(f.pay(f.example(75, [f.note]), f.note, 686 * f.ada, 14 * f.ada))
}

test pay_waives_a_zero_fee() {
  closing(fee_case(2000000, 0, 0))
}

test pay_waives_one_lovelace_below_the_fee_threshold() {
  closing(fee_case(39999980, 500, 0))
}

test pay_fails_when_a_subthreshold_fee_is_charged() fail {
  closing(fee_case(39999980, 500, 1999999))
}

test pay_charges_exactly_two_ada() {
  closing(fee_case(40000000, 500, 2000000))
}

test pay_fails_when_exactly_two_ada_is_waived() fail {
  closing(fee_case(40000000, 500, 0))
}

test pay_charges_one_lovelace_above_the_fee_threshold() {
  closing(fee_case(40000020, 500, 2000001))
}

test pay_rounds_a_five_percent_fee_down() {
  closing(fee_case(41000019, 500, 2050000))
}

test pay_fails_when_the_fee_rounds_up() fail {
  closing(fee_case(41000019, 500, 2050001))
}

test pay_fails_for_developer_one_lovelace_short() fail {
  run(f.at_output(f.payment(), 1, f.adjust(_, -1)))
}

test pay_fails_for_developer_one_lovelace_over() fail {
  run(f.at_output(f.payment(), 1, f.adjust(_, 1)))
}

test pay_fails_for_developer_with_the_wrong_stake() fail {
  run(
    f.at_output(
      f.payment(),
      1,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test pay_fails_for_developer_with_a_foreign_asset() fail {
  run(f.at_output(f.payment(), 1, f.foreign))
}

test pay_fails_for_developer_with_a_datum() fail {
  run(f.at_output(f.payment(), 1, f.with_datum))
}

test pay_fails_for_developer_with_a_reference_script() fail {
  run(f.at_output(f.payment(), 1, f.with_script))
}

test pay_fails_for_fee_one_lovelace_short() fail {
  run(f.at_output(f.payment(), 2, f.adjust(_, -1)))
}

test pay_fails_for_fee_one_lovelace_over() fail {
  run(f.at_output(f.payment(), 2, f.adjust(_, 1)))
}

test pay_fails_for_fee_with_the_wrong_stake() fail {
  run(
    f.at_output(
      f.payment(),
      2,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test pay_fails_for_fee_with_a_foreign_asset() fail {
  run(f.at_output(f.payment(), 2, f.foreign))
}

test pay_fails_for_fee_with_a_datum() fail {
  run(f.at_output(f.payment(), 2, f.with_datum))
}

test pay_fails_for_fee_with_a_reference_script() fail {
  run(f.at_output(f.payment(), 2, f.with_script))
}

test pay_fails_without_the_fee_output() fail {
  run(drop_output(f.payment(), 2))
}

test pay_fails_without_the_developer_output() fail {
  run(drop_output(f.payment(), 1))
}

test pay_fails_when_outputs_0_and_1_are_swapped() fail {
  run(moved(f.payment(), 0, 1))
}

test pay_fails_when_outputs_0_and_2_are_swapped() fail {
  run(moved(f.payment(), 0, 2))
}

test pay_fails_when_outputs_1_and_2_are_swapped() fail {
  run(moved(f.payment(), 1, 2))
}

test pay_fails_when_outputs_2_and_3_are_swapped() fail {
  run(moved(f.payment(), 2, 3))
}

test pay_fails_for_continuation_one_lovelace_short() fail {
  run(f.at_output(f.payment(), 0, f.adjust(_, -1)))
}

test pay_fails_for_continuation_one_lovelace_over() fail {
  run(f.at_output(f.payment(), 0, f.adjust(_, 1)))
}

test pay_fails_for_continuation_with_a_foreign_asset() fail {
  run(f.at_output(f.payment(), 0, f.foreign))
}

test pay_fails_for_continuation_with_a_reference_script() fail {
  run(f.at_output(f.payment(), 0, f.with_script))
}

test pay_fails_for_continuation_with_changed_terms() fail {
  run(
    f.at_output(
      f.payment(),
      0,
      f.with_state(_, fn(s) {
        Campaign { ..s, terms: Terms { ..s.terms, fee: 0 } }
      }),
    ),
  )
}

test pay_fails_for_continuation_with_redistributed_units() fail {
  run(
    f.at_output(
      f.payment(),
      0,
      f.with_state(_, fn(s) {
        Campaign { ..s, positions: [f.position(6, 26), f.position(7, 74)] }
      }),
    ),
  )
}

test pay_fails_for_continuation_without_new_evidence() fail {
  run(
    f.at_output(
      f.payment(),
      0,
      f.with_state(_, fn(s) { Campaign { ..s, evidence: [] } }),
    ),
  )
}

test pay_fails_when_new_evidence_is_prepended() fail {
  let c = f.pay(stage(2), f.note, 20 * f.ada, 0)
  run(
    f.at_output(
      c,
      0,
      f.with_state(_, fn(s) {
        Campaign { ..s, evidence: [f.note, ..c.state.evidence] }
      }),
    ),
  )
}

test pay_fails_when_a_continuation_mints() fail {
  run(f.with_mint(f.payment(), assets.from_asset(f.settings_policy, f.name, 1)))
}

test pay_fails_when_a_continuation_burns() fail {
  run(f.with_mint(f.payment(), assets.from_asset(f.policy, f.name, -1)))
}

test final_pay_fails_with_no_burn() fail {
  run(f.with_mint(f.last_payment(), assets.zero))
}

test final_pay_fails_with_wrong_burn_name() fail {
  run(f.with_mint(f.last_payment(), assets.from_asset(f.policy, "wrong", -1)))
}

test final_pay_fails_with_two_burned_tokens() fail {
  run(f.with_mint(f.last_payment(), assets.from_asset(f.policy, f.name, -2)))
}

test final_pay_fails_with_an_additional_mint() fail {
  run(
    f.with_mint(
      f.last_payment(),
      assets.add(f.last_payment().tx.mint, f.settings_policy, "extra", 1),
    ),
  )
}

test final_pay_fails_for_reserve_one_lovelace_short() fail {
  run(f.at_output(f.last_payment(), 0, f.adjust(_, -1)))
}

test final_pay_fails_for_reserve_with_another_payment_key() fail {
  run(
    f.at_output(
      f.last_payment(),
      0,
      fn(o) { Output { ..o, address: f.wallet(6) } },
    ),
  )
}

test final_pay_fails_for_reserve_with_another_stake() fail {
  run(
    f.at_output(
      f.last_payment(),
      0,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test final_pay_fails_for_reserve_with_a_foreign_asset() fail {
  run(f.at_output(f.last_payment(), 0, f.foreign))
}

test final_pay_fails_for_reserve_with_a_datum() fail {
  run(f.at_output(f.last_payment(), 0, f.with_datum))
}

test final_pay_fails_for_reserve_with_a_reference_script() fail {
  run(f.at_output(f.last_payment(), 0, f.with_script))
}

test final_pay_accepts_one_extra_lovelace_for_the_sponsor() {
  closing(top_up_from_change(f.last_payment(), 0))
}

test refund_fails_with_no_burn() fail {
  run(f.with_mint(f.cancelled(), assets.zero))
}

test refund_fails_with_wrong_burn_name() fail {
  run(f.with_mint(f.cancelled(), assets.from_asset(f.policy, "wrong", -1)))
}

test refund_fails_with_two_burned_tokens() fail {
  run(f.with_mint(f.cancelled(), assets.from_asset(f.policy, f.name, -2)))
}

test refund_fails_with_an_additional_mint() fail {
  run(
    f.with_mint(
      f.cancelled(),
      assets.add(f.cancelled().tx.mint, f.settings_policy, "extra", 1),
    ),
  )
}

test refund_fails_for_reserve_one_lovelace_short() fail {
  run(f.at_output(f.cancelled(), 0, f.adjust(_, -1)))
}

test refund_fails_for_reserve_with_another_payment_key() fail {
  run(
    f.at_output(
      f.cancelled(),
      0,
      fn(o) { Output { ..o, address: f.wallet(6) } },
    ),
  )
}

test refund_fails_for_reserve_with_another_stake() fail {
  run(
    f.at_output(
      f.cancelled(),
      0,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test refund_fails_for_reserve_with_a_foreign_asset() fail {
  run(f.at_output(f.cancelled(), 0, f.foreign))
}

test refund_fails_for_reserve_with_a_datum() fail {
  run(f.at_output(f.cancelled(), 0, f.with_datum))
}

test refund_fails_for_reserve_with_a_reference_script() fail {
  run(f.at_output(f.cancelled(), 0, f.with_script))
}

test refund_accepts_one_extra_lovelace_for_the_sponsor() {
  closing(top_up_from_change(f.cancelled(), 0))
}

test final_pay_fails_when_the_campaign_continues() fail {
  let c = f.last_payment()
  let next = Campaign { ..c.state, evidence: [f.note, "complete"] }
  run(
    f.with_mint(
      f.at_output(c, 0, fn(_) { f.box(next, c.state.terms.reserve) }),
      assets.zero,
    ),
  )
}

test pay_keeps_separate_outputs_for_identical_recipients() {
  let s = f.example(75, [f.note])
  let t = Terms {
    ..s.terms,
    developer: s.terms.sponsor,
    fee_to: s.terms.sponsor,
  }
  closing(
    f.pay(Campaign { ..s, terms: t }, "complete", 686 * f.ada, 14 * f.ada),
  )
}

test pay_fails_when_a_shared_developer_and_fee_output_is_merged() fail {
  let s = f.example(75, [])
  let t = Terms { ..s.terms, fee_to: s.terms.developer }
  let c = f.pay(Campaign { ..s, terms: t }, f.note, 294 * f.ada, 6 * f.ada)
  run(drop_output(f.at_output(c, 1, f.adjust(_, 6 * f.ada)), 2))
}

test refund_closes_an_empty_campaign() {
  closing(f.refund(f.empty(f.terms()), [], f.funding))
}

fn partial_refund(start: Int) -> Case {
  f.refund(
    f.example(74, []),
    [f.payout(f.wallet(6), 250 * f.ada), f.payout(f.wallet(7), 740 * f.ada)],
    start,
  )
}

test partial_refund_fails_one_ms_before_funding_deadline() fail {
  closing(partial_refund(f.funding - 1))
}

test partial_refund_passes_at_funding_deadline() {
  closing(partial_refund(f.funding))
}

test partial_refund_passes_one_ms_after_funding_deadline() {
  closing(partial_refund(f.funding + 1))
}

test sold_out_refund_returns_every_unpaid_unit() {
  closing(
    f.refund(
      f.example(75, []),
      [f.payout(f.wallet(6), 250 * f.ada), f.payout(f.wallet(7), 750 * f.ada)],
      f.first_deadline,
    ),
  )
}

test sold_out_refund_fails_at_the_funding_deadline() fail {
  run(
    f.refund(
      f.example(75, []),
      [f.payout(f.wallet(6), 250 * f.ada), f.payout(f.wallet(7), 750 * f.ada)],
      f.funding,
    ),
  )
}

test early_refund_accepts_quorum_without_a_lower_bound() {
  closing(
    f.signed(
      f.at_time(f.cancelled(), interval.everything),
      [f.key(3), f.key(4)],
    ),
  )
}

test early_refund_can_cancel_an_incomplete_sale() {
  closing(f.signed(partial_refund(f.funding - 1), [f.key(4), f.key(3)]))
}

test early_refund_fails_with_one_approver_of_two() fail {
  run(f.signed(f.at_time(f.cancelled(), interval.everything), [f.key(4)]))
}

test due_refund_fails_without_a_lower_bound() fail {
  run(
    f.at_time(f.cancelled(), interval.entirely_before(f.second_deadline + 1000)),
  )
}

test refund_fails_for_first_payout_one_lovelace_short() fail {
  run(f.at_output(f.cancelled(), 1, f.adjust(_, -1)))
}

test refund_fails_for_first_payout_with_another_stake() fail {
  run(
    f.at_output(
      f.cancelled(),
      1,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test refund_fails_for_first_payout_with_another_payment_key() fail {
  run(
    f.at_output(
      f.cancelled(),
      1,
      fn(o) { Output { ..o, address: f.wallet(8) } },
    ),
  )
}

test refund_fails_for_first_payout_with_a_token() fail {
  run(f.at_output(f.cancelled(), 1, f.foreign))
}

test refund_fails_for_first_payout_with_a_datum() fail {
  run(f.at_output(f.cancelled(), 1, f.with_datum))
}

test refund_fails_for_first_payout_with_a_reference_script() fail {
  run(f.at_output(f.cancelled(), 1, f.with_script))
}

test refund_accepts_one_extra_lovelace_for_the_first_position() {
  closing(top_up_from_change(f.cancelled(), 1))
}

test refund_fails_for_second_payout_one_lovelace_short() fail {
  run(f.at_output(f.cancelled(), 2, f.adjust(_, -1)))
}

test refund_fails_for_second_payout_with_another_stake() fail {
  run(
    f.at_output(
      f.cancelled(),
      2,
      fn(o) {
        Output { ..o, address: Address { ..o.address, stake_credential: None } }
      },
    ),
  )
}

test refund_fails_for_second_payout_with_another_payment_key() fail {
  run(
    f.at_output(
      f.cancelled(),
      2,
      fn(o) { Output { ..o, address: f.wallet(8) } },
    ),
  )
}

test refund_fails_for_second_payout_with_a_token() fail {
  run(f.at_output(f.cancelled(), 2, f.foreign))
}

test refund_fails_for_second_payout_with_a_datum() fail {
  run(f.at_output(f.cancelled(), 2, f.with_datum))
}

test refund_fails_for_second_payout_with_a_reference_script() fail {
  run(f.at_output(f.cancelled(), 2, f.with_script))
}

test refund_accepts_one_extra_lovelace_for_the_second_position() {
  closing(top_up_from_change(f.cancelled(), 2))
}

test refund_fails_when_outputs_0_and_1_are_swapped() fail {
  run(moved(f.cancelled(), 0, 1))
}

test refund_fails_when_outputs_1_and_2_are_swapped() fail {
  run(moved(f.cancelled(), 1, 2))
}

test refund_fails_when_outputs_2_and_3_are_swapped() fail {
  run(moved(f.cancelled(), 2, 3))
}

test refund_fails_with_the_last_payout_missing() fail {
  run(drop_output(f.cancelled(), 2))
}

test refund_pays_the_reserve_and_position_separately_to_the_sponsor() {
  let s = example_positions([f.position(2, 10)])
  closing(f.refund(s, [f.payout(s.terms.sponsor, 100 * f.ada)], f.funding))
}

test refund_fails_when_a_sponsors_position_is_merged_with_the_reserve() fail {
  let s = example_positions([f.position(2, 10)])
  let c = f.refund(s, [f.payout(s.terms.sponsor, 100 * f.ada)], f.funding)
  run(drop_output(f.at_output(c, 0, f.adjust(_, 100 * f.ada)), 1))
}

fn feeds(tx: Transaction, next: Case) -> Bool {
  list.expect_head(tx.outputs) == list.expect_head(next.tx.inputs).output
}

test worked_example_pays_980_ada_to_the_developer_and_20_in_fees() {
  let create = f.create(f.terms(), f.rules())
  let ana = f.purchase()
  let first = f.payment()
  let last = f.last_payment()
  let bruno = f.contribute(
    example_positions([f.position(6, 25)]),
    f.wallet(7),
    75,
    first.state.positions,
  )
  let refund = f.cancelled()
  expect [_, dev1, fee1, ..] = first.tx.outputs
  expect [_, dev2, fee2, ..] = last.tx.outputs
  and {
    campaign.campaign.mint(
      f.settings_policy,
      f.settings_token,
      types.Create { seed: f.ref(0) },
      f.policy,
      create,
    ),
    feeds(create, ana) && run(ana),
    feeds(ana.tx, bruno) && run(bruno),
    feeds(bruno.tx, first) && run(first),
    feeds(first.tx, refund) && closing(refund),
    feeds(first.tx, last),
    closing(last),
    assets.lovelace_of(dev1.value) + assets.lovelace_of(dev2.value) == 980 * f.ada,
    assets.lovelace_of(fee1.value) + assets.lovelace_of(fee2.value) == 20 * f.ada,
  }
}
