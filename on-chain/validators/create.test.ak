use aiken/builtin.{
  constr_data, i_data, list_data, replicate_byte, un_constr_data,
}
use aiken/collection/list
use aiken/interval
use campaign
use campaign/fixtures as f
use campaign/types.{
  Campaign, Close, Create, Milestone, ProtocolSettings, Rules, Terms,
}
use cardano/address.{
  Address, Inline, Pointer, VerificationKey, from_script, from_verification_key,
  with_delegation_script,
}
use cardano/assets
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

fn run(tx: Transaction) -> Bool {
  campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Create { seed: f.ref(0) },
    f.policy,
    tx,
  )
}

fn standard() -> Transaction {
  f.create(f.terms(), f.rules())
}

fn named_seed(seed: OutputReference, name: ByteArray) -> Bool {
  let tx = standard()
  expect [input] = tx.inputs
  let action = Create { seed }
  let raw: Data = action
  let named = f.change_output(
    tx,
    0,
    fn(o) {
      Output {
        ..o,
        value: assets.from_lovelace(f.terms().reserve)
          |> assets.add(f.policy, name, 1),
      }
    },
  )
  campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    action,
    f.policy,
    Transaction {
      ..named,
      inputs: [Input { ..input, output_reference: seed }],
      mint: assets.from_asset(f.policy, name, 1),
      redeemers: [Pair(transaction.Mint(f.policy), raw)],
    },
  )
}

test create_hashes_the_spent_output_index() {
  named_seed(
    f.ref(1),
    #"da70525853b6f5dac364301858843c66014bd58ae1571249d409cb9cdb12392a",
  )
}

test create_hashes_the_spent_transaction_id() {
  named_seed(
    OutputReference { ..f.ref(0), transaction_id: replicate_byte(32, 34) },
    #"522b2bb2a5e6eac9da6b577f183ae6f4cb7bc8af5a68e554d39dd8ac0011f3d5",
  )
}

test create_fails_with_the_first_seed_name_for_a_second_spent_seed() fail {
  named_seed(f.ref(1), f.name)
}

test create_finds_settings_after_an_unrelated_reference() {
  let tx = standard()
  let other = Input {
    output_reference: f.ref(9),
    output: f.payout(f.wallet(90), 2 * f.ada),
  }
  run(Transaction { ..tx, reference_inputs: [other, ..tx.reference_inputs] })
}

test create_fails_with_an_extra_asset_in_the_settings_reference() fail {
  reference(f.foreign)
}

fn terms(t: Terms) -> Bool {
  run(f.create(t, f.rules()))
}

fn configured(r: Rules) -> Bool {
  run(f.create(f.terms(), r))
}

fn at_zero(change: fn(Output) -> Output) -> Bool {
  run(f.change_output(standard(), 0, change))
}

fn mint(value: assets.Assets) -> Bool {
  run(Transaction { ..standard(), mint: value })
}

fn reference(change: fn(Output) -> Output) -> Bool {
  let tx = standard()
  expect [i] = tx.reference_inputs
  run(
    Transaction {
      ..tx,
      reference_inputs: [Input { ..i, output: change(i.output) }],
    },
  )
}

fn as_data(value: Data) -> Data {
  value
}

fn open_settings() -> Data {
  as_data(ProtocolSettings { rules: f.rules() })
}

fn current(value: Data, pending: Option<Data>) -> Bool {
  run(
    Transaction { ..standard(), reference_inputs: [f.settings(value, pending)] },
  )
}

fn fee(rate: Int) -> Bool {
  run(
    f.create(Terms { ..f.terms(), fee: rate }, Rules { ..f.rules(), fee: rate }),
  )
}

fn fee_to(addr: Address) -> Bool {
  run(
    f.create(
      Terms { ..f.terms(), fee_to: addr },
      Rules { ..f.rules(), fee_to: addr },
    ),
  )
}

fn milestone(price: Int, deadline: Int) -> Milestone {
  Milestone { unit_price: price, deadline }
}

fn deadline(at: Int) -> Bool {
  terms(Terms { ..f.terms(), milestones: [milestone(2 * f.ada, at)] })
}

fn in_range(range: interval.Interval) -> Bool {
  run(Transaction { ..standard(), validity_range: range })
}

fn altered_record(record: Data, index: Int, extra: List<Data>) -> Data {
  constr_data(index, list.concat(un_constr_data(record).2nd, extra))
}

test create_mints_the_seed_vector_at_output_zero() {
  run(standard())
}

test create_fails_without_the_seed() fail {
  run(Transaction { ..standard(), inputs: [] })
}

test create_fails_when_seed_is_only_a_reference() fail {
  let tx = standard()
  run(
    Transaction {
      ..tx,
      inputs: [],
      reference_inputs: list.concat(tx.inputs, tx.reference_inputs),
    },
  )
}

test create_fails_with_a_different_seed_index() fail {
  campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Create { seed: f.ref(1) },
    f.policy,
    standard(),
  )
}

test create_fails_without_mint() fail {
  mint(assets.zero)
}

test create_fails_with_two_tokens() fail {
  mint(assets.from_asset(f.policy, f.name, 2))
}

test create_fails_with_a_burn() fail {
  mint(assets.from_asset(f.policy, f.name, -1))
}

test create_fails_with_another_name() fail {
  mint(assets.from_asset(f.policy, "wrong", 1))
}

test create_fails_under_another_policy() fail {
  mint(assets.from_asset(f.settings_policy, f.name, 1))
}

test create_fails_with_extra_name() fail {
  mint(assets.add(standard().mint, f.policy, "extra", 1))
}

test create_fails_with_a_foreign_mint() fail {
  mint(assets.add(standard().mint, f.settings_policy, "extra", 1))
}

test create_fails_with_a_foreign_burn() fail {
  mint(assets.add(standard().mint, f.settings_policy, "extra", -1))
}

test create_fails_without_output_zero() fail {
  run(Transaction { ..standard(), outputs: [] })
}

test create_fails_with_campaign_at_output_one() fail {
  let tx = standard()
  run(
    Transaction {
      ..tx,
      outputs: [f.payout(f.wallet(90), 2 * f.ada), ..tx.outputs],
    },
  )
}

test create_fails_at_a_key_address() fail {
  at_zero(fn(o) { Output { ..o, address: f.wallet(1) } })
}

test create_fails_at_another_script() fail {
  at_zero(fn(o) { Output { ..o, address: from_script(f.settings_policy) } })
}

test create_fails_with_a_staked_campaign_address() fail {
  at_zero(
    fn(o) {
      Output { ..o, address: with_delegation_script(o.address, f.key(1)) }
    },
  )
}

test create_fails_with_a_foreign_asset() fail {
  at_zero(f.foreign)
}

test create_fails_with_a_reference_script() fail {
  at_zero(f.with_script)
}

test create_fails_one_lovelace_below_reserve() fail {
  at_zero(f.adjust(_, -1))
}

test create_fails_one_lovelace_above_reserve() fail {
  at_zero(f.adjust(_, 1))
}

test create_fails_with_no_campaign_token() fail {
  at_zero(
    fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, -1) } },
  )
}

test create_fails_with_two_campaign_tokens() fail {
  at_zero(
    fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, 1) } },
  )
}

test create_fails_with_the_wrong_token_in_output_zero() fail {
  at_zero(
    fn(o) {
      Output {
        ..o,
        value: assets.from_lovelace(f.terms().reserve)
          |> assets.add(f.policy, "wrong", 1),
      }
    },
  )
}

test create_fails_with_no_datum() fail {
  at_zero(fn(o) { Output { ..o, datum: NoDatum } })
}

test create_fails_with_a_hashed_datum() fail {
  at_zero(fn(o) { Output { ..o, datum: DatumHash(f.ref(0).transaction_id) } })
}

test create_fails_with_initial_positions() fail {
  at_zero(
    f.with_state(_, fn(s) { Campaign { ..s, positions: [f.position(6, 2)] } }),
  )
}

test create_fails_with_initial_evidence() fail {
  at_zero(f.with_state(_, fn(s) { Campaign { ..s, evidence: [f.note] } }))
}

test create_fails_with_a_wrong_datum_constructor() fail {
  at_zero(
    fn(o) {
      Output {
        ..o,
        datum: InlineDatum(altered_record(f.empty(f.terms()), 1, [])),
      }
    },
  )
}

test create_fails_with_extra_datum_fields() fail {
  at_zero(
    fn(o) {
      Output {
        ..o,
        datum: InlineDatum(altered_record(f.empty(f.terms()), 0, [i_data(1)])),
      }
    },
  )
}

test create_fails_with_extra_terms_fields() fail {
  at_zero(
    fn(o) {
      let extra = altered_record(f.terms(), 0, [i_data(1)])
      Output {
        ..o,
        datum: InlineDatum(
          constr_data(0, [extra, list_data([]), list_data([])]),
        ),
      }
    },
  )
}

test create_fails_without_the_sponsor_signature() fail {
  run(Transaction { ..standard(), extra_signatories: [f.key(90)] })
}

test create_fails_without_settings() fail {
  run(Transaction { ..standard(), reference_inputs: [] })
}

test create_fails_with_a_forged_settings_policy() fail {
  reference(
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(f.policy, f.settings_token, 1)
          |> assets.add("", "", 5 * f.ada),
      }
    },
  )
}

test create_fails_with_another_settings_name() fail {
  reference(
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(f.settings_policy, "other", 1)
          |> assets.add("", "", 5 * f.ada),
      }
    },
  )
}

test create_fails_with_two_settings_tokens() fail {
  reference(
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(f.settings_policy, f.settings_token, 2)
          |> assets.add("", "", 5 * f.ada),
      }
    },
  )
}

test create_fails_with_a_settings_datum_hash() fail {
  reference(fn(o) { Output { ..o, datum: DatumHash(f.ref(0).transaction_id) } })
}

test create_fails_with_closed_settings() fail {
  configured(Rules { ..f.rules(), open: False })
}

test create_fails_when_only_pending_settings_are_open() fail {
  current(
    ProtocolSettings { rules: Rules { ..f.rules(), open: False } },
    Some(open_settings()),
  )
}

test create_ignores_a_malformed_pending_value() {
  current(ProtocolSettings { rules: f.rules() }, Some(i_data(9)))
}

test create_fails_when_current_is_an_integer() fail {
  current(i_data(7), Some(open_settings()))
}

test create_fails_with_an_unwrapped_rules_record() fail {
  current(f.rules(), Some(open_settings()))
}

test create_fails_with_an_extra_wrapper_field() fail {
  current(
    altered_record(ProtocolSettings { rules: f.rules() }, 0, [i_data(1)]),
    Some(open_settings()),
  )
}

test create_fails_with_the_wrong_wrapper_constructor() fail {
  current(constr_data(1, [as_data(f.rules())]), Some(open_settings()))
}

test create_fails_with_rules_of_the_wrong_type() fail {
  current(constr_data(0, [i_data(1)]), Some(open_settings()))
}

test create_fails_with_extra_rules_fields() fail {
  current(
    constr_data(0, [altered_record(f.rules(), 0, [i_data(1)])]),
    Some(open_settings()),
  )
}

test create_fails_with_the_wrong_rules_constructor() fail {
  current(
    constr_data(0, [altered_record(f.rules(), 1, [])]),
    Some(open_settings()),
  )
}

test create_fails_when_current_has_a_malformed_open_flag() fail {
  current(
    constr_data(
      0,
      [
        constr_data(
          0,
          [i_data(1), i_data(2), i_data(50), i_data(200), as_data(f.wallet(5))],
        ),
      ],
    ),
    Some(open_settings()),
  )
}

test create_fails_title_of_0_bytes() fail {
  terms(Terms { ..f.terms(), title: replicate_byte(0, 255) })
}

test create_accepts_title_of_1_bytes() {
  terms(Terms { ..f.terms(), title: replicate_byte(1, 255) })
}

test create_accepts_title_of_64_bytes() {
  terms(Terms { ..f.terms(), title: replicate_byte(64, 255) })
}

test create_fails_title_of_65_bytes() fail {
  terms(Terms { ..f.terms(), title: replicate_byte(65, 255) })
}

test create_fails_brief_of_0_bytes() fail {
  terms(Terms { ..f.terms(), brief: replicate_byte(0, 255) })
}

test create_accepts_brief_of_1_bytes() {
  terms(Terms { ..f.terms(), brief: replicate_byte(1, 255) })
}

test create_accepts_brief_of_1000_bytes() {
  terms(Terms { ..f.terms(), brief: replicate_byte(1000, 255) })
}

test create_fails_brief_of_1001_bytes() fail {
  terms(Terms { ..f.terms(), brief: replicate_byte(1001, 255) })
}

test create_fails_when_developer_has_a_script() fail {
  terms(Terms { ..f.terms(), developer: from_script(f.key(1)) })
}

test create_fails_when_developer_has_a_pointer() fail {
  terms(
    Terms {
      ..f.terms(),
      developer: Address {
        ..f.wallet(1),
        stake_credential: Some(
          Pointer { slot_number: 2, transaction_index: 0, certificate_index: 0 },
        ),
      },
    },
  )
}

test create_fails_when_developer_has_a_short_stake_key() fail {
  terms(
    Terms {
      ..f.terms(),
      developer: Address {
        ..f.wallet(1),
        stake_credential: Some(Inline(VerificationKey(#"00"))),
      },
    },
  )
}

test create_fails_when_developer_has_a_long_stake_script() fail {
  terms(
    Terms {
      ..f.terms(),
      developer: with_delegation_script(f.wallet(1), replicate_byte(29, 1)),
    },
  )
}

test create_fails_when_developer_has_a_short_payment_key() fail {
  terms(
    Terms {
      ..f.terms(),
      developer: from_verification_key(replicate_byte(27, 0)),
    },
  )
}

test create_fails_when_developer_has_a_long_payment_key() fail {
  terms(
    Terms {
      ..f.terms(),
      developer: from_verification_key(replicate_byte(29, 0)),
    },
  )
}

test create_fails_when_sponsor_has_a_script() fail {
  terms(Terms { ..f.terms(), sponsor: from_script(f.key(2)) })
}

test create_fails_when_sponsor_has_a_pointer() fail {
  terms(
    Terms {
      ..f.terms(),
      sponsor: Address {
        ..f.wallet(2),
        stake_credential: Some(
          Pointer { slot_number: 2, transaction_index: 0, certificate_index: 0 },
        ),
      },
    },
  )
}

test create_fails_when_sponsor_has_a_short_stake_key() fail {
  terms(
    Terms {
      ..f.terms(),
      sponsor: Address {
        ..f.wallet(2),
        stake_credential: Some(Inline(VerificationKey(#"00"))),
      },
    },
  )
}

test create_fails_when_sponsor_has_a_long_stake_script() fail {
  terms(
    Terms {
      ..f.terms(),
      sponsor: with_delegation_script(f.wallet(2), replicate_byte(29, 1)),
    },
  )
}

test create_fails_when_sponsor_has_a_short_payment_key() fail {
  let t = Terms {
    ..f.terms(),
    sponsor: from_verification_key(replicate_byte(27, 0)),
  }
  run(
    Transaction {
      ..f.create(t, f.rules()),
      extra_signatories: [replicate_byte(27, 0)],
    },
  )
}

test create_fails_when_sponsor_has_a_long_payment_key() fail {
  let t = Terms {
    ..f.terms(),
    sponsor: from_verification_key(replicate_byte(29, 0)),
  }
  run(
    Transaction {
      ..f.create(t, f.rules()),
      extra_signatories: [replicate_byte(29, 0)],
    },
  )
}

test create_accepts_enterprise_and_script_stake_addresses() {
  terms(
    Terms {
      ..f.terms(),
      developer: from_verification_key(f.key(1)),
      sponsor: with_delegation_script(f.wallet(2), f.key(22)),
    },
  )
}

test create_fails_with_a_repeated_approver() fail {
  terms(Terms { ..f.terms(), approvers: [f.key(3), f.key(4), f.key(3)] })
}

test create_fails_with_the_developers_key_among_approvers() fail {
  terms(Terms { ..f.terms(), approvers: [f.key(3), f.key(1)] })
}

test create_fails_with_a_short_approver() fail {
  terms(Terms { ..f.terms(), approvers: [f.key(3), replicate_byte(27, 0)] })
}

test create_fails_with_a_long_approver() fail {
  terms(Terms { ..f.terms(), approvers: [f.key(3), replicate_byte(29, 0)] })
}

test create_fails_with_six_approvers() fail {
  terms(Terms { ..f.terms(), approvers: list.map(list.range(3, 8), f.key) })
}

test create_fails_with_no_approvers() fail {
  run(
    f.create(
      Terms { ..f.terms(), approvers: [], quorum: 1 },
      Rules { ..f.rules(), min_quorum: 1 },
    ),
  )
}

test create_accepts_five_approvers() {
  terms(
    Terms {
      ..f.terms(),
      approvers: list.map(list.range(3, 7), f.key),
      quorum: 5,
    },
  )
}

test create_accepts_one_approver_and_a_negative_settings_floor() {
  run(
    f.create(
      Terms { ..f.terms(), approvers: [f.key(3)], quorum: 1 },
      Rules { ..f.rules(), min_quorum: -8 },
    ),
  )
}

test create_fails_with_zero_quorum_even_if_settings_allow_it() fail {
  run(
    f.create(
      Terms { ..f.terms(), quorum: 0 },
      Rules { ..f.rules(), min_quorum: -1 },
    ),
  )
}

test create_fails_below_the_settings_quorum() fail {
  terms(Terms { ..f.terms(), quorum: 1 })
}

test create_fails_above_the_approver_count() fail {
  terms(Terms { ..f.terms(), quorum: 3 })
}

test create_fails_with_an_unreachable_settings_quorum() fail {
  configured(Rules { ..f.rules(), min_quorum: 6 })
}

test create_fails_with_zero_minimum() fail {
  terms(Terms { ..f.terms(), minimum: 0, goal: 0 })
}

test create_fails_with_minimum_above_goal() fail {
  terms(Terms { ..f.terms(), minimum: 3, goal: 2 })
}

test create_accepts_minimum_equal_to_goal() {
  terms(Terms { ..f.terms(), minimum: 3, goal: 3 })
}

test create_accepts_one_unit_minimum() {
  terms(Terms { ..f.terms(), minimum: 1, goal: 50 })
}

test create_accepts_exact_settings_cap() {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 2, goal: 20 },
      Rules { ..f.rules(), max_contributors: 10 },
    ),
  )
}

test create_fails_with_one_unit_above_settings_cap() fail {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 2, goal: 21 },
      Rules { ..f.rules(), max_contributors: 10 },
    ),
  )
}

test create_accepts_hard_cap_with_hostile_settings() {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 2, goal: 100 },
      Rules { ..f.rules(), max_contributors: 1000000 },
    ),
  )
}

test create_fails_with_one_unit_above_the_hard_cap() fail {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 2, goal: 101 },
      Rules { ..f.rules(), max_contributors: 1000000 },
    ),
  )
}

test create_fails_with_zero_contributor_limit() fail {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 1, goal: 1 },
      Rules { ..f.rules(), max_contributors: 0 },
    ),
  )
}

test create_fails_with_negative_contributor_limit() fail {
  run(
    f.create(
      Terms { ..f.terms(), minimum: 1, goal: 1 },
      Rules { ..f.rules(), max_contributors: -1 },
    ),
  )
}

test create_fails_with_no_milestones() fail {
  terms(Terms { ..f.terms(), milestones: [] })
}

test create_fails_with_5_milestones() fail {
  terms(
    Terms {
      ..f.terms(),
      milestones: list.map(
        list.range(1, 5),
        fn(i) { milestone(2 * f.ada, f.funding + i) },
      ),
    },
  )
}

test create_fails_with_a_unit_price_of_1999999() fail {
  terms(
    Terms { ..f.terms(), milestones: [milestone(1999999, f.first_deadline)] },
  )
}

test create_accepts_a_unit_price_of_2000000() {
  terms(
    Terms { ..f.terms(), milestones: [milestone(2000000, f.first_deadline)] },
  )
}

test create_accepts_a_unit_price_of_2000001() {
  terms(
    Terms { ..f.terms(), milestones: [milestone(2000001, f.first_deadline)] },
  )
}

test create_fails_with_an_unbounded_creation_start() fail {
  in_range(interval.entirely_before(f.funding - 1000))
}

test create_fails_with_an_unbounded_creation_end() fail {
  in_range(interval.after(f.creation_start))
}

test create_fails_with_an_exclusive_creation_start() fail {
  in_range(interval.entirely_between(f.creation_start, f.funding - 1000))
}

test create_fails_with_an_inclusive_creation_end() fail {
  in_range(interval.between(f.creation_start, f.funding - 1000))
}

test create_accepts_end_one_ms_before_funding() {
  in_range(f.creation_range(f.funding - 1))
}

test create_fails_end_at_funding() fail {
  in_range(f.creation_range(f.funding))
}

test create_fails_end_one_ms_after_funding() fail {
  in_range(f.creation_range(f.funding + 1))
}

test create_fails_first_milestone_one_ms_before_funding() fail {
  deadline(f.funding - 1)
}

test create_fails_first_milestone_at_funding() fail {
  deadline(f.funding)
}

test create_accepts_first_milestone_one_ms_after_funding() {
  deadline(f.funding + 1)
}

fn second_deadline(at: Int) -> Bool {
  terms(
    Terms {
      ..f.terms(),
      milestones: [
        milestone(2 * f.ada, f.first_deadline),
        milestone(2 * f.ada, at),
      ],
    },
  )
}

test create_fails_milestone_one_ms_before_its_predecessor() fail {
  second_deadline(f.first_deadline - 1)
}

test create_fails_milestone_at_its_predecessor() fail {
  second_deadline(f.first_deadline)
}

test create_accepts_milestone_one_ms_after_its_predecessor() {
  second_deadline(f.first_deadline + 1)
}

test create_accepts_last_deadline_one_ms_before_one_year() {
  second_deadline(f.creation_start + 365 * 86_400_000 - 1)
}

test create_accepts_last_deadline_at_one_year() {
  second_deadline(f.creation_start + 365 * 86_400_000)
}

test create_fails_last_deadline_one_ms_after_one_year() fail {
  second_deadline(f.creation_start + 365 * 86_400_000 + 1)
}

test create_fails_with_fee_minus_one() fail {
  fee(-1)
}

test create_accepts_fee_0() {
  fee(0)
}

test create_accepts_fee_499() {
  fee(499)
}

test create_accepts_fee_500() {
  fee(500)
}

test create_fails_with_fee_501() fail {
  fee(501)
}

test create_fails_with_a_fee_different_from_settings() fail {
  terms(Terms { ..f.terms(), fee: 201 })
}

test create_fails_with_a_different_fee_stake_credential() fail {
  terms(Terms { ..f.terms(), fee_to: from_verification_key(f.key(5)) })
}

test create_accepts_a_script_fee_collector() {
  fee_to(with_delegation_script(from_script(f.key(8)), f.key(9)))
}

test create_fails_with_a_short_fee_payment_key() fail {
  fee_to(from_verification_key(#"ab"))
}

test create_fails_with_a_long_fee_payment_script() fail {
  fee_to(from_script(replicate_byte(29, 0)))
}

test create_fails_with_a_short_fee_stake_script() fail {
  fee_to(with_delegation_script(f.wallet(1), #""))
}

test create_fails_with_a_fee_pointer() fail {
  fee_to(
    Address {
      ..f.wallet(5),
      stake_credential: Some(
        Pointer { slot_number: 1, transaction_index: 0, certificate_index: 0 },
      ),
    },
  )
}

fn close_with(value: assets.Assets) -> Bool {
  let tx = Transaction { ..f.cancelled().tx, mint: value }
  campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Close,
    f.policy,
    tx,
  )
}

test close_fails_with_an_empty_mint() fail {
  close_with(assets.zero)
}

test close_fails_with_a_positive_mint() fail {
  close_with(assets.from_asset(f.policy, f.name, 1))
}

test close_fails_with_two_burns() fail {
  close_with(assets.from_asset(f.policy, f.name, -2))
}

test close_fails_with_a_foreign_burn() fail {
  close_with(assets.from_asset(f.settings_policy, f.name, -1))
}

test close_fails_with_a_second_name() fail {
  close_with(assets.add(f.cancelled().tx.mint, f.policy, "extra", -1))
}

test close_fails_with_a_second_policy() fail {
  close_with(assets.add(f.cancelled().tx.mint, f.settings_policy, "extra", 1))
}
