use aiken/builtin.{replicate_byte}
use aiken/collection/list
use aiken/interval.{Interval}
use campaign/fixtures.{ada, key, payout, position, wallet} as f
use campaign/types.{Campaign, Position, Terms} as campaign_types
use cardano/address.{from_script, from_verification_key, with_delegation_key}
use cardano/assets
use cardano/transaction.{Input, NoDatum, Output, Transaction}
use club
use club/fixtures.{Case,
  ballot, empty, opening, sold, source, terms, window} as c
use club/types.{Close, Club, ClubTerms, Open}

fn opens(tx: Transaction) -> Bool {
  club.club.mint(f.policy, Open { seed: f.ref(1) }, c.policy, tx)
}

fn run(step: Case) -> Bool {
  club.club.spend(f.policy, Some(step.state), step.action, f.ref(3), step.tx)
}

fn closes(step: Case) -> Bool {
  run(step) && club.club.mint(f.policy, Close, c.policy, step.tx)
}

fn feeds(tx: Transaction, next: Case) -> Bool {
  list.expect_head(tx.outputs) == list.expect_head(next.tx.inputs).output
}

test worked_example_opens_buys_votes_changes_vote_and_settles_25_75() {
  let start = standard()
  let sale = c.purchase()
  let no = ballot(6, False)
  let yes = ballot(7, True)
  let changed = ballot(6, True)
  let first = c.voting(sold([]), no, [no])
  let second = c.voting(sold([no]), yes, [yes, no])
  let revote = c.voting(sold([yes, no]), changed, [changed, yes])
  let finish = c.approved()
  and {
    opens(start),
    feeds(start, sale) && run(sale),
    feeds(sale.tx, first) && run(first),
    feeds(first.tx, second) && run(second),
    feeds(second.tx, revote) && run(revote),
    feeds(revote.tx, finish) && closes(finish),
  }
}

fn standard() -> Transaction {
  opening(source(), empty())
}

fn configured(t: ClubTerms) -> Bool {
  opens(opening(source(), Club { ..empty(), terms: t }))
}

fn from_campaign(t: Terms, members: List<Position>) -> Bool {
  let project = Campaign { terms: t, positions: members, evidence: [f.note] }
  let units = list.foldl(members, 0, fn(p, sum) { sum + p.units })
  let state = Club { ..empty(), terms: ClubTerms { ..terms(), members } }
  opens(opening(f.box(project, t.reserve + units * 7 * ada), state))
}

fn with_members(members: List<Position>) -> Bool {
  from_campaign(f.terms(), members)
}

fn reference(change: fn(Output) -> Output) -> Bool {
  let tx = standard()
  expect [i] = tx.reference_inputs
  opens(
    Transaction {
      ..tx,
      reference_inputs: [Input { ..i, output: change(i.output) }],
    },
  )
}

test open_finds_campaign_after_unrelated_reference() {
  let tx = standard()
  let other = Input {
    output_reference: f.ref(9),
    output: payout(wallet(90), 2 * ada),
  }
  opens(Transaction { ..tx, reference_inputs: [other, ..tx.reference_inputs] })
}

test open_requires_the_spent_seed() fail {
  let other = Input {
    output_reference: f.ref(9),
    output: payout(wallet(90), 12 * ada),
  }
  opens(Transaction { ..standard(), inputs: [other] })
}

test open_rejects_token_named_for_another_seed() fail {
  let tx = standard()
  let renamed = f.change_output(
    tx,
    0,
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(c.policy, f.name, 1)
          |> assets.add("", "", 10 * ada),
      }
    },
  )
  opens(Transaction { ..renamed, mint: assets.from_asset(c.policy, f.name, 1) })
}

test open_rejects_additional_mint() fail {
  let tx = standard()
  opens(Transaction { ..tx, mint: assets.add(tx.mint, c.policy, "another", 1) })
}

test open_requires_developer_even_when_members_sign() fail {
  opens(Transaction { ..standard(), extra_signatories: [key(6), key(7)] })
}

test open_rejects_reserve_one_lovelace_short() fail {
  opens(f.change_output(standard(), 0, f.adjust(_, -1)))
}

test open_rejects_prefilled_ballots() fail {
  opens(opening(source(), Club { ..empty(), ballots: [ballot(6, True)] }))
}

test open_rejects_existing_sales() fail {
  opens(opening(source(), sold([])))
}

test open_rejects_reference_script_on_new_club() fail {
  opens(f.change_output(standard(), 0, f.with_script))
}

test open_rejects_staked_club_address() fail {
  opens(
    f.change_output(
      standard(),
      0,
      fn(o) { Output { ..o, address: with_delegation_key(o.address, key(1)) } },
    ),
  )
}

test open_requires_a_campaign_reference() fail {
  opens(Transaction { ..standard(), reference_inputs: [] })
}

test open_rejects_campaign_token_from_another_policy() fail {
  reference(
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(f.settings_policy, f.name, 1)
          |> assets.add("", "", 740 * ada),
      }
    },
  )
}

test open_rejects_another_campaign_id() fail {
  configured(ClubTerms { ..terms(), campaign_id: c.name })
}

test open_rejects_campaign_token_at_another_address() fail {
  reference(fn(o) { Output { ..o, address: from_script(f.settings_policy) } })
}

test open_rejects_two_campaign_tokens() fail {
  reference(
    fn(o) { Output { ..o, value: assets.add(o.value, f.policy, f.name, 1) } },
  )
}

test open_requires_inline_campaign_datum() fail {
  reference(fn(o) { Output { ..o, datum: NoDatum } })
}

test open_rejects_an_unpaid_campaign_before_its_first_deadline() fail {
  let tx = opening(f.box(f.example(75, []), 1_040 * ada), empty())
  opens(
    Transaction { ..tx, validity_range: window(f.funding, f.first_deadline) },
  )
}

test open_requires_an_unpaid_next_milestone() fail {
  opens(opening(f.box(f.example(75, [f.note, "complete"]), 40 * ada), empty()))
}

test open_rejects_campaign_one_unit_short_even_when_positions_match() fail {
  with_members([position(6, 25), position(7, 74)])
}

test open_rejects_changed_developer_stake_even_with_correct_signature() fail {
  configured(ClubTerms { ..terms(), developer: from_verification_key(key(1)) })
}

test open_rejects_redistributed_units() fail {
  configured(
    ClubTerms { ..terms(), members: [position(6, 26), position(7, 74)] },
  )
}

test open_rejects_one_member() fail {
  with_members([position(6, 100)])
}

test open_rejects_a_single_key_split_across_stake_addresses() fail {
  with_members(
    [
      position(6, 25),
      Position { refund_to: from_verification_key(key(6)), units: 75 },
    ],
  )
}

test open_rejects_developer_as_member() fail {
  with_members([position(1, 25), position(7, 75)])
}

test open_rejects_member_as_beneficiary_despite_different_stake() fail {
  configured(
    ClubTerms { ..terms(), beneficiary: from_verification_key(key(7)) },
  )
}

test open_rejects_script_beneficiary() fail {
  configured(
    ClubTerms { ..terms(), beneficiary: from_script(f.settings_policy) },
  )
}

test open_accepts_eight_members() {
  with_members(
    [position(11, 30), ..list.map(list.range(12, 18), position(_, 10))],
  )
}

test open_rejects_nine_members() fail {
  with_members(
    [position(11, 20), ..list.map(list.range(12, 19), position(_, 10))],
  )
}

fn at_goal(goal: Int) -> Bool {
  from_campaign(
    Terms { ..f.terms(), goal, minimum: 25_000_000 },
    [position(6, 250_000_000), position(7, goal - 250_000_000)],
  )
}

test open_accepts_one_billion_units() {
  at_goal(1_000_000_000)
}

test open_rejects_one_unit_above_a_billion() fail {
  at_goal(1_000_000_001)
}

test open_accepts_non_utf8_at_byte_limits_and_developer_half() {
  configured(
    ClubTerms {
      ..terms(),
      offer: replicate_byte(128, 255),
      proposal: replicate_byte(160, 255),
      price: 80 * ada,
      grant: 2 * ada,
    },
  )
}

test open_rejects_oversized_offer() fail {
  configured(ClubTerms { ..terms(), offer: replicate_byte(129, 255) })
}

test open_rejects_empty_proposal() fail {
  configured(ClubTerms { ..terms(), proposal: "" })
}

test open_rejects_developer_one_lovelace_below_half() fail {
  configured(ClubTerms { ..terms(), price: 80 * ada - 1 })
}

test open_rejects_grant_below_minimum() fail {
  configured(ClubTerms { ..terms(), grant: 2 * ada - 1 })
}

test open_accepts_maximum_price_grant_and_voting_deadline() {
  configured(
    ClubTerms {
      ..terms(),
      price: 100_000_000_000_000,
      grant: 100_000_000_000_000,
      vote_close: f.first_deadline + 31_536_000_000,
    },
  )
}

test open_rejects_price_above_maximum() fail {
  configured(ClubTerms { ..terms(), price: 100_000_000_000_001 })
}

test open_rejects_grant_above_maximum() fail {
  configured(ClubTerms { ..terms(), grant: 100_000_000_000_001 })
}

test open_accepts_minimum_post_expense_share() {
  configured(ClubTerms { ..terms(), per_sale: 10_666_667 })
}

test open_rejects_post_expense_share_one_lovelace_short() fail {
  configured(ClubTerms { ..terms(), per_sale: 10_666_666 })
}

test open_rejects_end_after_next_milestone() fail {
  opens(
    Transaction {
      ..standard(),
      validity_range: window(f.first_deadline, f.second_deadline + 1),
    },
  )
}

test open_requires_finite_start() fail {
  opens(
    Transaction {
      ..standard(),
      validity_range: interval.entirely_before(f.second_deadline),
    },
  )
}

test open_requires_nonempty_range() fail {
  opens(
    Transaction {
      ..standard(),
      validity_range: window(f.second_deadline, f.second_deadline),
    },
  )
}

test open_rejects_end_at_sales_close() fail {
  configured(ClubTerms { ..terms(), sales_close: f.second_deadline })
}

test open_rejects_voting_window_one_ms_short_of_two_minutes() fail {
  configured(ClubTerms { ..terms(), vote_close: c.vote_close - 1 })
}

test open_rejects_vote_close_one_ms_beyond_a_year() fail {
  configured(
    ClubTerms { ..terms(), vote_close: f.first_deadline + 31_536_000_001 },
  )
}

fn at_output(step: Case, index: Int, change: fn(Output) -> Output) -> Bool {
  run(Case { ..step, tx: f.change_output(step.tx, index, change) })
}

fn at_time(step: Case, range: Interval) -> Bool {
  run(Case { ..step, tx: Transaction { ..step.tx, validity_range: range } })
}

fn with_mint(step: Case, mint: assets.Assets) -> Bool {
  run(Case { ..step, tx: Transaction { ..step.tx, mint } })
}

fn with_input(change: fn(Output) -> Output) -> Bool {
  let step = c.purchase()
  expect [i, ..rest] = step.tx.inputs
  let inputs = [Input { ..i, output: change(i.output) }, ..rest]
  run(Case { ..step, tx: Transaction { ..step.tx, inputs } })
}

fn redirect(o: Output) -> Output {
  Output { ..o, address: wallet(99) }
}

test spend_rejects_campaign_as_second_script_input() fail {
  let step = c.purchase()
  let other = Input { output_reference: f.ref(9), output: source() }
  let tx = Transaction { ..step.tx, inputs: [other, ..step.tx.inputs] }
  run(Case { ..step, tx })
}

test spend_rejects_missing_club_token() fail {
  with_input(fn(o) { Output { ..o, value: assets.from_lovelace(10 * ada) } })
}

test spend_rejects_token_from_another_policy() fail {
  with_input(
    fn(o) {
      Output {
        ..o,
        value: assets.from_asset(f.policy, c.name, 1)
          |> assets.add("", "", 10 * ada),
      }
    },
  )
}

test spend_rejects_underfunded_input() fail {
  with_input(f.adjust(_, -1))
}

test buy_adds_second_sale_without_spending_prior_treasury() {
  let twice = Club { ..sold([]), sales: 2 }
  let sale = c.buy(sold([]), twice, 90 * ada)
  let finish = c.settlement(
    twice,
    [payout(wallet(6), 20 * ada), payout(wallet(7), 60 * ada)],
  )
  run(sale) && feeds(sale.tx, finish) && closes(finish)
}

test buy_rejects_one_ms_after_sales_close() fail {
  at_time(c.purchase(), interval.entirely_before(c.sales_close + 1))
}

test buy_rejects_unbounded_end() fail {
  at_time(c.purchase(), interval.everything)
}

test buy_rejects_one_lovelace_missing_from_treasury() fail {
  at_output(c.purchase(), 0, f.adjust(_, -1))
}

test buy_rejects_changed_proposal() fail {
  let next = Club {
    ..sold([]),
    terms: ClubTerms { ..terms(), proposal: "Different work" },
  }
  run(c.buy(empty(), next, 50 * ada))
}

test buy_rejects_missing_sales_increment() fail {
  run(c.buy(empty(), empty(), 50 * ada))
}

test buy_rejects_token_sent_to_key() fail {
  at_output(c.purchase(), 0, redirect)
}

test buy_rejects_mint_on_continuation() fail {
  with_mint(c.purchase(), assets.from_asset(f.policy, f.name, 1))
}

test buy_rejects_another_asset_in_club() fail {
  at_output(c.purchase(), 0, f.foreign)
}

test buy_rejects_redirected_developer_payment() fail {
  at_output(c.purchase(), 1, redirect)
}

test buy_rejects_developer_payment_one_lovelace_short() fail {
  at_output(c.purchase(), 1, f.adjust(_, -1))
}

test buy_rejects_datum_on_developer_payment() fail {
  at_output(c.purchase(), 1, f.with_datum)
}

fn first_vote() -> Case {
  let yes = ballot(6, True)
  c.voting(sold([]), yes, [yes])
}

test vote_rejects_signature_of_another_member() fail {
  let step = first_vote()
  let tx = Transaction { ..step.tx, extra_signatories: [key(7)] }
  run(Case { ..step, tx })
}

test vote_rejects_signed_nonmember_ballot() fail {
  let vote = ballot(1, True)
  run(c.voting(sold([]), vote, [vote]))
}

test vote_rejects_start_one_ms_before_sales_close() fail {
  at_time(first_vote(), window(c.sales_close - 1, c.vote_close))
}

test vote_rejects_end_one_ms_after_vote_close() fail {
  at_time(first_vote(), window(c.sales_close, c.vote_close + 1))
}

test vote_rejects_grant_one_lovelace_over_quarter() fail {
  let state = Club {
    ..sold([]),
    terms: ClubTerms { ..terms(), grant: 10 * ada + 1 },
  }
  let yes = ballot(6, True)
  run(c.voting(state, yes, [yes]))
}

test vote_rejects_previous_ballot_left_in_place() fail {
  let previous = ballot(6, True)
  let change = ballot(6, False)
  run(c.voting(sold([previous]), change, [change, previous]))
}

test vote_rejects_removing_another_members_ballot() fail {
  let yes = ballot(7, True)
  run(c.voting(sold([ballot(6, False)]), yes, [yes]))
}

test vote_rejects_approval_different_from_redeemer() fail {
  run(c.voting(sold([]), ballot(6, False), [ballot(6, True)]))
}

test vote_rejects_treasury_withdrawal() fail {
  at_output(first_vote(), 0, f.adjust(_, -1))
}

test settle_without_sales_only_returns_the_reserve() {
  closes(c.settlement(empty(), []))
}

test settle_without_votes_distributes_the_full_treasury() {
  closes(c.settlement(sold([]), c.full_shares()))
}

test settle_returns_full_shares_when_only_the_75_unit_member_approves() {
  closes(c.settlement(sold([ballot(7, True)]), c.full_shares()))
}

test settle_rejects_grant_when_75_approves_and_25_dissents() fail {
  let state = sold([ballot(6, False), ballot(7, True)])
  run(c.settlement(state, c.approved_payments()))
}

test settle_rejects_grant_for_two_approvals_at_exactly_half_the_units() fail {
  let t = ClubTerms {
    ..terms(),
    members: [position(6, 25), position(7, 25), position(9, 50)],
  }
  let state = Club { ..c.approved().state, terms: t }
  run(
    c.settlement(
      state,
      [
        payout(wallet(8), 10 * ada),
        payout(wallet(6), 7_500_000),
        payout(wallet(7), 7_500_000),
        payout(wallet(9), 15 * ada),
      ],
    ),
  )
}

test settle_pays_grant_for_two_approvals_one_unit_over_half() {
  let t = ClubTerms {
    ..terms(),
    members: [position(6, 25), position(7, 26), position(9, 49)],
  }
  let state = Club { ..c.approved().state, terms: t }
  closes(
    c.settlement(
      state,
      [
        payout(wallet(8), 10 * ada),
        payout(wallet(6), 7_500_000),
        payout(wallet(7), 7_800_000),
        payout(wallet(9), 14_700_000),
      ],
    ),
  )
}

test settle_returns_full_shares_if_grant_is_over_cap_even_with_approvals() {
  let t = ClubTerms { ..terms(), grant: 10 * ada + 1 }
  let state = Club { ..c.approved().state, terms: t }
  closes(c.settlement(state, c.full_shares()))
}

fn rounded() -> Case {
  let members = list.map(list.range(11, 18), position(_, 10))
  let t = ClubTerms { ..terms(), members, per_sale: 40_000_007 }
  let votes = list.map(list.range(11, 15), ballot(_, True))
  let state = Club { ..sold(votes), terms: t }
  // Eight equal shares of 30,000,007 leave seven lovelace after flooring.
  let first_seven = list.map(
    list.range(11, 17),
    fn(i) { payout(wallet(i), 3_750_000) },
  )
  let shares = list.concat(first_seven, [payout(wallet(18), 3_750_007)])
  c.settlement(state, [payout(wallet(8), 10 * ada), ..shares])
}

test settle_assigns_all_seven_rounding_lovelace_to_last_of_eight() {
  closes(rounded())
}

test settle_rejects_sending_rounding_dust_to_an_earlier_member() fail {
  let step = rounded()
  let tx = f.change_output(step.tx, 2, f.adjust(_, 7))
    |> f.change_output(9, f.adjust(_, -7))
  run(Case { ..step, tx })
}

test settle_rejects_one_ms_before_vote_close() fail {
  at_time(c.approved(), interval.after(c.vote_close - 1))
}

test settle_requires_a_lower_bound() fail {
  at_time(c.approved(), interval.everything)
}

test settle_requires_burn() fail {
  with_mint(c.approved(), assets.zero)
}

test settle_rejects_burning_another_club() fail {
  with_mint(c.approved(), assets.from_asset(c.policy, f.name, -1))
}

test close_rejects_mint_instead_of_burn() fail {
  club.club.mint(f.policy, Close, c.policy, standard())
}

test close_rejects_burning_another_policy() fail {
  let tx = Transaction {
    ..c.approved().tx,
    mint: assets.from_asset(f.policy, c.name, -1),
  }
  club.club.mint(f.policy, Close, c.policy, tx)
}

test close_rejects_burning_an_additional_asset() fail {
  let tx = c.approved().tx
  let mint = assets.add(tx.mint, c.policy, "another", -1)
  club.club.mint(f.policy, Close, c.policy, Transaction { ..tx, mint })
}

test settle_rejects_redirected_reserve() fail {
  at_output(c.approved(), 0, redirect)
}

test settle_rejects_reserve_one_lovelace_over() fail {
  at_output(c.approved(), 0, f.adjust(_, 1))
}

test settle_rejects_redirected_grant() fail {
  at_output(c.approved(), 1, redirect)
}

test settle_rejects_grant_one_lovelace_short() fail {
  at_output(c.approved(), 1, f.adjust(_, -1))
}

test settle_rejects_member_payment_with_wrong_stake() fail {
  at_output(
    c.approved(),
    2,
    fn(o) { Output { ..o, address: from_verification_key(key(6)) } },
  )
}

test settle_rejects_reference_script_on_member_payment() fail {
  at_output(c.approved(), 2, f.with_script)
}

test settle_rejects_last_member_one_lovelace_short() fail {
  at_output(c.approved(), 3, f.adjust(_, -1))
}
