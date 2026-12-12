use aiken/builtin.{replicate_byte}
use aiken/collection/list
use aiken/interval.{Interval, after, entirely_before}
use campaign/fixtures.{ada, key, payout, position, ref, wallet} as f
use campaign/types.{Position, ProtocolSettings, Rules} as campaign_types
use cardano/address.{from_script, from_verification_key, with_delegation_script}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use club/fixtures.{ballot, window}
use venture
use venture/fixtures.{
  Step, approved, back, buy, deliver, example, finish, funded, initial, market,
  opening, refund, release, sales_close, settle, terms, vote, vote_close, voted,
} as v
use venture/types.{Close, Open, Venture, VentureTerms}

fn opens(tx: Transaction) -> Bool {
  venture.venture.mint(
    f.settings_policy,
    f.settings_token,
    Open { seed: f.ref(0) },
    v.policy,
    tx,
  )
}

test open_binds_settings_and_developer_to_the_consumed_seed() {
  opens(opening(terms(), f.rules()))
}

test open_rejects_goals_of_eight() fail {
  opens(opening(VentureTerms { ..terms(), goal: 8, minimum_yes: 5 }, f.rules()))
}

fn configured(t: VentureTerms) -> Bool {
  opens(opening(t, f.rules()))
}

fn largest() -> VentureTerms {
  VentureTerms {
    ..terms(),
    title: replicate_byte(64, 255),
    brief: replicate_byte(384, 255),
    offer: replicate_byte(128, 255),
    goal: 7,
  }
}

test open_accepts_maximum_lengths_years_and_fee_with_script_stake() {
  let fee_to = from_script(key(8)) |> with_delegation_script(key(9))
  let t = VentureTerms {
    ..largest(),
    vote_close: f.creation_start + 31_536_000_000,
    sale_window: 31_536_000_000,
    price: 100_000_000 * ada,
    fee: 500,
    fee_to,
  }
  opens(opening(t, Rules { ..f.rules(), fee: 500, fee_to }))
}

test open_accepts_minimum_prices_and_quorum_floor() {
  let t = VentureTerms {
    ..terms(),
    goal: 2,
    minimum_yes: 2,
    unit_price: 2 * ada,
    price: 6 * ada,
    per_sale: 4 * ada,
  }
  opens(opening(t, Rules { ..f.rules(), min_quorum: 1 }))
}

test open_needs_current_settings_even_if_next_settings_are_open() fail {
  let current = ProtocolSettings { rules: Rules { ..f.rules(), open: False } }
  let next: Data = ProtocolSettings { rules: f.rules() }
  opens(
    Transaction {
      ..opening(terms(), f.rules()),
      reference_inputs: [f.settings(current, Some(next))],
    },
  )
}

test open_requires_settings_nft() fail {
  opens(Transaction { ..opening(terms(), f.rules()), reference_inputs: [] })
}

test open_requires_developer_signature() fail {
  opens(
    Transaction { ..opening(terms(), f.rules()), extra_signatories: [key(6)] },
  )
}

test open_rejects_script_developer() fail {
  configured(VentureTerms { ..terms(), developer: from_script(key(1)) })
}

test open_requires_spent_seed() fail {
  let tx = opening(terms(), f.rules())
  let input = list.expect_head(tx.inputs)
  opens(
    Transaction { ..tx, inputs: [Input { ..input, output_reference: ref(1) }] },
  )
}

test open_rejects_script_inputs() fail {
  let tx = opening(terms(), f.rules())
  let extra = Input {
    output_reference: ref(3),
    output: f.box(f.empty(f.terms()), 40 * ada),
  }
  opens(Transaction { ..tx, inputs: [extra, ..tx.inputs] })
}

test open_rejects_additional_token() fail {
  let tx = opening(terms(), f.rules())
  opens(Transaction { ..tx, mint: assets.add(tx.mint, v.policy, "other", 1) })
}

test open_rejects_prefilled_votes() fail {
  let state = Venture { ..initial(), ballots: [ballot(6, True)] }
  opens(
    Transaction {
      ..opening(terms(), f.rules()),
      outputs: [v.box(state, 15 * ada)],
    },
  )
}

test open_requires_full_reserve() fail {
  opens(f.change_output(opening(terms(), f.rules()), 0, f.adjust(_, -1)))
}

test open_rejects_oversized_brief() fail {
  configured(VentureTerms { ..terms(), brief: replicate_byte(385, 1) })
}

test open_cannot_exceed_settings_cap() fail {
  opens(opening(terms(), Rules { ..f.rules(), max_contributors: 4 }))
}

test open_rejects_possible_tied_approval() fail {
  configured(VentureTerms { ..terms(), goal: 6, minimum_yes: 3 })
}

test open_rejects_quorum_below_settings() fail {
  opens(opening(terms(), Rules { ..f.rules(), min_quorum: 3 }))
}

test open_rejects_quorum_above_settings_floor() fail {
  configured(VentureTerms { ..terms(), quorum: 3 })
}

test open_rejects_quorum_above_minimum_yes() fail {
  opens(
    opening(
      VentureTerms { ..terms(), quorum: 5 },
      Rules { ..f.rules(), min_quorum: 5 },
    ),
  )
}

test open_rejects_overpriced_target() fail {
  configured(VentureTerms { ..terms(), unit_price: 20_000_000 * ada + 1 })
}

test open_rejects_below_minimum_unit_price() fail {
  configured(VentureTerms { ..terms(), unit_price: 2 * ada - 1 })
}

test open_requires_sale_to_pay_minimum_share_to_every_possible_backer() fail {
  configured(VentureTerms { ..terms(), per_sale: 10 * ada - 1 })
}

test open_requires_sale_to_leave_developer_two_ada() fail {
  configured(VentureTerms { ..terms(), price: 42 * ada - 1 })
}

test open_rejects_fee_mismatch() fail {
  configured(VentureTerms { ..terms(), fee: 100 })
}

test open_rejects_fee_above_limit_even_in_settings() fail {
  opens(
    opening(
      VentureTerms { ..terms(), fee: 501 },
      Rules { ..f.rules(), fee: 501 },
    ),
  )
}

test open_rejects_redirected_fee() fail {
  configured(VentureTerms { ..terms(), fee_to: from_verification_key(key(5)) })
}

test open_rejects_malformed_fee_payment_hash() fail {
  let fee_to = from_script("x")
  opens(
    opening(VentureTerms { ..terms(), fee_to }, Rules { ..f.rules(), fee_to }),
  )
}

test open_must_expire_strictly_before_funding_deadline() fail {
  configured(VentureTerms { ..terms(), funding_deadline: f.funding - 1 })
}

test open_rejects_vote_window_one_ms_short() fail {
  configured(VentureTerms { ..terms(), vote_close: vote_close - 1 })
}

test open_rejects_vote_beyond_one_year() fail {
  configured(
    VentureTerms { ..terms(), vote_close: f.creation_start + 31_536_000_001 },
  )
}

test open_rejects_sale_window_one_ms_short() fail {
  configured(VentureTerms { ..terms(), sale_window: 119_999 })
}

test open_requires_finite_start() fail {
  opens(
    Transaction {
      ..opening(terms(), f.rules()),
      validity_range: entirely_before(f.funding - 1),
    },
  )
}

fn run(s: Step) -> Bool {
  venture.venture.spend(
    f.settings_policy,
    f.settings_token,
    Some(s.state),
    s.action,
    ref(1),
    s.tx,
  )
}

fn burn(tx: Transaction) -> Bool {
  venture.venture.mint(f.settings_policy, f.settings_token, Close, v.policy, tx)
}

fn follows(tx: Transaction, steps: List<Step>) -> Bool {
  when steps is {
    [] -> burn(tx)
    [step, ..rest] -> and {
        list.expect_head(tx.outputs) == list.expect_head(step.tx.inputs).output,
        run(step),
        follows(step.tx, rest),
      }
  }
}

fn partial() -> Venture {
  Venture { ..initial(), positions: [position(6, 1)] }
}

test worked_example_including_changed_vote_unrelated_resolver_and_settler() {
  let tx = opening(terms(), f.rules())
  let two = Venture { ..partial(), positions: [position(6, 1), position(7, 3)] }
  let no = ballot(7, False)
  let a = ballot(6, True)
  let b = ballot(7, True)
  opens(tx) && follows(
    tx,
    [
      back(initial(), position(6, 1)),
      back(partial(), position(7, 3)),
      back(two, position(8, 1)),
      deliver(funded(), f.note),
      vote(voted([]), no, [no]),
      vote(voted([no]), a, [a, no]),
      vote(voted([a, no]), b, [b, a]),
      example(),
      buy(market(0)),
      finish(),
    ],
  )
}

fn signed(s: Step, signer: Int) -> Bool {
  run(
    Step { ..s, tx: Transaction { ..s.tx, extra_signatories: [key(signer)] } },
  )
}

fn at_time(s: Step, range: Interval) -> Bool {
  run(Step { ..s, tx: Transaction { ..s.tx, validity_range: range } })
}

fn changed(s: Step, index: Int, edit: fn(Output) -> Output) -> Bool {
  run(Step { ..s, tx: f.change_output(s.tx, index, edit) })
}

fn changed_state(s: Step, state: Venture) -> Bool {
  changed(s, 0, fn(o) { Output { ..o, datum: InlineDatum(state) } })
}

fn first() -> Step {
  back(initial(), position(6, 1))
}

test spend_rejects_unbounded_end() fail {
  at_time(finish(), after(sales_close))
}

test spend_rejects_non_positive_start() fail {
  at_time(first(), window(0, 1))
}

test spend_accepts_six_hours_exactly() {
  at_time(first(), window(f.funding - 21_600_000, f.funding))
}

test spend_rejects_window_one_ms_too_long() fail {
  at_time(first(), window(f.funding - 21_600_001, f.funding))
}

test spend_rejects_empty_window() fail {
  at_time(first(), window(f.funding, f.funding))
}

test spend_rejects_two_script_inputs_sharing_a_payout() fail {
  let s = finish()
  let extra = Input {
    output_reference: ref(3),
    output: f.box(f.empty(f.terms()), 40 * ada),
  }
  run(Step { ..s, tx: Transaction { ..s.tx, inputs: [extra, ..s.tx.inputs] } })
}

test spend_rejects_an_unauthenticated_state() fail {
  let s = first()
  expect [i, ..rest] = s.tx.inputs
  let no_token = Output { ..i.output, value: assets.from_lovelace(15 * ada) }
  let inputs = [Input { ..i, output: no_token }, ..rest]
  run(Step { ..s, tx: Transaction { ..s.tx, inputs } })
}

test spend_rejects_an_input_with_another_policy() fail {
  let s = first()
  expect [i, ..rest] = s.tx.inputs
  let value = assets.from_lovelace(15 * ada) |> assets.add(f.policy, f.name, 1)
  let inputs = [Input { ..i, output: Output { ..i.output, value } }, ..rest]
  run(Step { ..s, tx: Transaction { ..s.tx, inputs } })
}

test spend_rejects_locked_value_below_approving_deposits() fail {
  let s = example()
  expect [i, ..rest] = s.tx.inputs
  let inputs = [Input { ..i, output: f.adjust(i.output, -1) }, ..rest]
  run(Step { ..s, tx: Transaction { ..s.tx, inputs } })
}

test spend_rejects_mint_during_continuation() fail {
  let s = first()
  run(
    Step {
      ..s,
      tx: Transaction { ..s.tx, mint: assets.from_asset(f.policy, f.name, 1) },
    },
  )
}

test spend_rejects_reference_script_on_continuation() fail {
  changed(first(), 0, f.with_script)
}

test back_requires_refund_key_signature() fail {
  signed(first(), 7)
}

test back_rejects_payment_to_script() fail {
  run(back(initial(), Position { refund_to: from_script(key(6)), units: 1 }))
}

test back_rejects_developer_under_another_stake() fail {
  run(
    back(
      initial(),
      Position { refund_to: from_verification_key(key(1)), units: 1 },
    ),
  )
}

test back_rejects_repeated_key_under_another_stake() fail {
  run(
    back(
      partial(),
      Position { refund_to: from_verification_key(key(6)), units: 1 },
    ),
  )
}

test back_rejects_quorum_made_unreachable() fail {
  let state = Venture {
    ..initial(),
    terms: VentureTerms { ..terms(), quorum: 3 },
  }
  run(back(state, position(6, 4)))
}

test back_rejects_zero_units() fail {
  run(back(initial(), position(6, 0)))
}

test back_rejects_oversubscription() fail {
  let state = Venture { ..partial(), positions: [position(6, 3)] }
  run(back(state, position(7, 3)))
}

test back_rejects_deposit_one_lovelace_short() fail {
  changed(first(), 0, f.adjust(_, -1))
}

test back_rejects_one_ms_late() fail {
  at_time(first(), window(f.funding, f.funding + 1))
}

test back_rejects_reordering_positions() fail {
  let next = Venture {
    ..partial(),
    positions: [position(7, 3), position(6, 1)],
  }
  changed_state(back(partial(), position(7, 3)), next)
}

test deliver_requires_developer_signature() fail {
  signed(deliver(funded(), f.note), 6)
}

test deliver_rejects_shortfall() fail {
  run(deliver(partial(), f.note))
}

test deliver_rejects_empty_evidence() fail {
  run(deliver(funded(), ""))
}

test deliver_rejects_evidence_one_byte_too_long() fail {
  run(deliver(funded(), replicate_byte(129, 2)))
}

test deliver_rejects_replacement() fail {
  run(deliver(voted([]), "another release"))
}

test deliver_rejects_one_ms_late() fail {
  at_time(
    deliver(funded(), f.note),
    window(f.first_deadline, f.first_deadline + 1),
  )
}

fn first_vote() -> Step {
  let yes = ballot(6, True)
  vote(voted([]), yes, [yes])
}

test vote_requires_voter_signature() fail {
  signed(first_vote(), 7)
}

test vote_requires_position_even_with_signature() fail {
  let outsider = ballot(9, True)
  run(vote(voted([]), outsider, [outsider]))
}

test vote_rejects_missing_evidence() fail {
  let yes = ballot(6, True)
  run(vote(funded(), yes, [yes]))
}

test vote_rejects_one_ms_late() fail {
  at_time(first_vote(), window(vote_close, vote_close + 1))
}

test vote_rejects_retaining_an_older_yes() fail {
  let yes = ballot(6, True)
  let no = ballot(6, False)
  run(vote(voted([yes]), no, [no, yes]))
}

test vote_rejects_deleting_someone_elses_vote() fail {
  let yes = ballot(6, True)
  run(vote(voted([ballot(7, False)]), yes, [yes]))
}

test vote_cannot_replace_evidence() fail {
  changed_state(
    first_vote(),
    Venture { ..voted([ballot(6, True)]), evidence: Some("changed") },
  )
}

test resolve_refunds_after_funding_shortfall() {
  let s = refund(partial(), f.funding)
  run(s) && burn(s.tx)
}

test resolve_rejects_release_one_ms_before_vote_close() fail {
  at_time(example(), window(vote_close - 1, vote_close + 1000))
}

test resolve_cannot_shorten_sales_by_one_ms() fail {
  run(release(approved(), sales_close - 1, v.payments()))
}

test resolve_empty_project_returns_only_reserve() {
  run(refund(initial(), f.funding))
}

test resolve_rejects_shortfall_refund_one_ms_early() fail {
  run(refund(partial(), f.funding - 1))
}

test resolve_refunds_full_goal_without_delivery_at_deadline() {
  run(refund(funded(), f.first_deadline))
}

test resolve_waits_for_delivery_even_when_funding_has_closed() fail {
  run(refund(funded(), f.first_deadline - 1))
}

test resolve_returns_every_deposit_without_votes() {
  run(refund(voted([]), vote_close))
}

test resolve_waits_for_votes_even_if_none_have_arrived() fail {
  run(refund(voted([]), vote_close - 1))
}

test resolve_rejects_short_refund() fail {
  changed(refund(funded(), f.first_deadline), 2, f.adjust(_, -1))
}

test resolve_rejects_refund_to_different_stake_for_same_payment_key() fail {
  changed(
    refund(voted([]), vote_close),
    1,
    fn(o) { Output { ..o, address: from_verification_key(key(6)) } },
  )
}

fn lone_majority() -> Venture {
  Venture {
    ..voted([ballot(7, True)]),
    terms: VentureTerms { ..terms(), minimum_yes: 3 },
  }
}

test resolve_refunds_one_key_holding_enough_units() {
  run(refund(lone_majority(), vote_close))
}

test resolve_rejects_payment_on_one_key_holding_enough_units() fail {
  run(
    release(
      lone_majority(),
      sales_close,
      [
        payout(wallet(1), 75 * ada),
        payout(wallet(6), 25 * ada),
        payout(wallet(8), 25 * ada),
      ],
    ),
  )
}

fn tie() -> Venture {
  Venture {
    ..approved(),
    terms: VentureTerms { ..terms(), goal: 6 },
    positions: [position(6, 1), position(7, 2), position(8, 3)],
  }
}

test resolve_refunds_two_keys_tied_on_units() {
  run(refund(tie(), vote_close))
}

test resolve_rejects_payment_on_two_keys_tied_on_units() fail {
  run(
    release(
      tie(),
      sales_close,
      [payout(wallet(1), 75 * ada), payout(wallet(8), 75 * ada)],
    ),
  )
}

test resolve_counts_revoked_yes_as_no() {
  let no = ballot(6, False)
  let other = ballot(7, True)
  let revoke = vote(approved(), no, [no, other])
  run(revoke) && follows(revoke.tx, [refund(voted([no, other]), vote_close)])
}

test resolve_rejects_refunding_after_both_thresholds_pass() fail {
  run(refund(approved(), vote_close))
}

test resolve_rejects_second_release() fail {
  run(release(market(0), sales_close, v.payments()))
}

test resolve_honors_a_higher_settings_quorum() {
  let state = Venture {
    ..approved(),
    terms: VentureTerms { ..terms(), quorum: 3 },
  }
  run(refund(state, vote_close))
}

test resolve_honors_a_higher_units_threshold_than_simple_majority() {
  let state = Venture {
    ..approved(),
    terms: VentureTerms { ..terms(), minimum_yes: 5 },
  }
  run(refund(state, vote_close))
}

test resolve_rejects_discounting_the_reserve() fail {
  changed(example(), 0, f.adjust(_, -1))
}

test resolve_rejects_mutating_votes_for_future_revenue() fail {
  changed_state(
    example(),
    Venture { ..market(0), ballots: [ballot(7, True), ballot(8, True)] },
  )
}

test resolve_rejects_full_payment_including_abstention() fail {
  run(
    release(
      approved(),
      sales_close,
      [payout(wallet(1), 122_500_000), payout(wallet(5), 2_500_000)],
    ),
  )
}

test resolve_rejects_reduced_fee_at_two_ada_threshold() fail {
  changed(example(), 2, f.adjust(_, -1))
}

test resolve_rejects_developer_output_with_datum() fail {
  changed(example(), 1, f.with_datum)
}

test resolve_rejects_short_abstention_refund() fail {
  changed(example(), 3, f.adjust(_, -1))
}

test resolve_omits_fee_one_lovelace_below_threshold() {
  let state = Venture {
    ..approved(),
    terms: VentureTerms { ..terms(), unit_price: 24_999_999 },
  }
  run(
    release(
      state,
      sales_close,
      [payout(wallet(1), 99_999_996), payout(wallet(8), 24_999_999)],
    ),
  )
}

test resolve_delayed_by_one_day_still_preserves_full_sales_window() {
  let s = release(approved(), sales_close + 86_400_000, v.payments())
  at_time(s, window(vote_close + 86_400_000, vote_close + 86_401_000))
}

test resolve_rejects_sales_close_outside_safe_integer_range() fail {
  let deadline = 9_007_199_254_740_992
  let s = release(approved(), deadline, v.payments())
  at_time(s, window(deadline - 121_000, deadline - 120_000))
}

fn seven() -> Venture {
  let keys = list.range(6, 12)
  Venture {
    ..initial(),
    terms: VentureTerms { ..largest(), per_sale: 14 * ada + 6 },
    positions: list.map(keys, position(_, 1)),
    evidence: Some(replicate_byte(128, 255)),
    ballots: list.map(list.reverse(keys), ballot(_, True)),
  }
}

test resolve_seven_positions_refunds_all_in_original_order() {
  let state = Venture {
    ..seven(),
    ballots: list.map(list.range(6, 12), ballot(_, False)),
  }
  let s = refund(state, vote_close)
  run(s) && burn(s.tx)
}

fn mixed() -> Step {
  let state = Venture {
    ..seven(),
    ballots: [
      ballot(12, False),
      ballot(11, True),
      ballot(10, True),
      ballot(8, True),
      ballot(7, False),
      ballot(6, True),
    ],
  }
  release(
    state,
    sales_close,
    [
      payout(wallet(1), 98 * ada),
      payout(wallet(5), 2 * ada),
      payout(wallet(7), 25 * ada),
      payout(wallet(9), 25 * ada),
      payout(wallet(12), 25 * ada),
    ],
  )
}

test resolve_seven_positions_refunds_no_and_absent_keys_in_order() {
  run(mixed())
}

test resolve_rejects_missing_final_no_refund() fail {
  changed(mixed(), 5, fn(o) { Output { ..o, address: wallet(90) } })
}

test buy_requires_successful_resolution() fail {
  changed(buy(approved()), 0, f.adjust(_, 40 * ada))
}

test buy_rejects_ambiguous_required_signers() fail {
  let s = buy(market(0))
  run(
    Step {
      ..s,
      tx: Transaction { ..s.tx, extra_signatories: [key(9), key(10)] },
    },
  )
}

test buy_requires_named_buyer() fail {
  signed(buy(market(0)), 8)
}

test buy_requires_full_developer_payment() fail {
  changed(buy(market(0)), 1, f.adjust(_, -1))
}

test buy_requires_full_pool_contribution() fail {
  changed(buy(market(0)), 0, f.adjust(_, -1))
}

test buy_does_not_add_buyer_to_supporters() fail {
  let state = Venture {
    ..market(1),
    ballots: [ballot(9, True), ..approved().ballots],
  }
  changed_state(buy(market(0)), state)
}

test buy_accepts_gross_receipts_at_ceiling() {
  run(buy(market(999_999)))
}

test buy_rejects_gross_receipts_above_ceiling() fail {
  run(buy(market(1_000_000)))
}

test buy_rejects_one_ms_late() fail {
  at_time(buy(market(0)), window(sales_close, sales_close + 1))
}

test settle_requires_successful_resolution() fail {
  run(settle(initial(), []))
}

test settle_without_sales_only_returns_reserve() {
  let s = settle(market(0), [])
  run(s) && burn(s.tx)
}

test settle_rejects_one_ms_early() fail {
  at_time(finish(), window(sales_close - 1, sales_close))
}

test settle_rejects_redirected_reserve() fail {
  changed(finish(), 0, fn(o) { Output { ..o, address: wallet(90) } })
}

test settle_rejects_redirecting_share_to_abstainer() fail {
  changed(finish(), 1, fn(o) { Output { ..o, address: wallet(8) } })
}

test settle_rejects_ballot_order_instead_of_deposit_order() fail {
  run(
    settle(
      market(1),
      [payout(wallet(7), 30 * ada), payout(wallet(6), 10 * ada)],
    ),
  )
}

test settle_rejects_additional_asset_in_share() fail {
  changed(finish(), 2, f.foreign)
}

fn rounded() -> Step {
  let state = Venture { ..seven(), sales_close: Some(sales_close), sales: 1 }
  let six = list.map(list.range(6, 11), fn(i) { payout(wallet(i), 2 * ada) })
  settle(state, list.concat(six, [payout(wallet(12), 2 * ada + 6)]))
}

test settle_seven_positions_last_backer_receives_all_six_rounding_lovelace() {
  let s = rounded()
  run(s) && burn(s.tx)
}

test settle_rejects_moving_last_lovelace_to_first_backer() fail {
  let s = rounded()
  let tx = f.change_output(s.tx, 1, f.adjust(_, 1))
    |> f.change_output(7, f.adjust(_, -1))
  run(Step { ..s, tx })
}

test settle_requires_exact_token_burn() fail {
  let s = finish()
  let mint = assets.from_asset(v.policy, replicate_byte(32, 0), -1)
  run(Step { ..s, tx: Transaction { ..s.tx, mint } })
}

test burn_rejects_additional_burn() fail {
  let tx = finish().tx
  burn(Transaction { ..tx, mint: assets.add(tx.mint, v.policy, "other", -1) })
}

test burn_rejects_positive_mint() fail {
  burn(opening(terms(), f.rules()))
}
