use aiken/builtin.{replicate_byte}
use aiken/collection/list
use aiken/interval.{Interval, after, entirely_before}
use campaign/fixtures.{ada, key, payout, position, ref, wallet} as f
use campaign/types.{Position, ProtocolSettings, Rules} as campaign_types
use cardano/address.{from_script, from_verification_key}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Mint, Output, Spend, Transaction, placeholder,
}
use club/fixtures.{ballot, window}
use club/types.{Ballot} as club_types
use treasury
use treasury/types.{
  Action, Buy, Close, Invoice, Join, Open, Propose, Resolve, Settle, Treasury,
  TreasuryTerms, Vote,
}

const policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const end = 1_800_000_120_000

const vote_close = 1_800_000_240_000

const expiry = 1_800_001_000_000

fn terms() -> TreasuryTerms {
  TreasuryTerms {
    name: "Tools",
    purpose: "Maintain our integration",
    members: [position(6, 25), position(7, 75)],
    unit_price: ada,
    offer: "Installation",
    price: 20 * ada,
    max_invoice: 25 * ada,
    spend_limit: 30 * ada,
    funding_deadline: f.funding,
    vote_window: 120_000,
    closes_at: expiry,
  }
}

fn initial() -> Treasury {
  Treasury {
    terms: terms(),
    joined: [key(6)],
    sales: 0,
    spent: 0,
    proposers: [],
    pending: None,
  }
}

fn funded() -> Treasury {
  Treasury { ..initial(), joined: [key(7), key(6)] }
}

fn sold() -> Treasury {
  Treasury { ..funded(), sales: 1 }
}

// Use the independent seed vector for ref(0) from the campaign tests.
fn box(t: Treasury, balance: Int) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(balance) |> assets.add(policy, f.name, 1),
    datum: InlineDatum(t),
    reference_script: None,
  }
}

fn opening(t: TreasuryTerms) -> Transaction {
  let action: Data = Open { seed: ref(0) }
  let first = list.expect_head(t.members)
  let balance = 15 * ada + first.units * t.unit_price
  // These campaign restrictions must not bar treasury creation.
  let rules = Rules { ..f.rules(), min_quorum: 5, max_contributors: 1 }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: ref(0),
        output: payout(wallet(90), balance + 2 * ada),
      },
    ],
    reference_inputs: [f.settings(ProtocolSettings { rules }, None)],
    outputs: [box(Treasury { ..initial(), terms: t }, balance)],
    validity_range: f.creation_range(f.funding - 1),
    extra_signatories: [key(6)],
    mint: assets.from_asset(policy, f.name, 1),
    redeemers: [Pair(Mint(policy), action)],
    fee: 2 * ada,
  }
}

fn opens(tx: Transaction) -> Bool {
  treasury.treasury.mint(
    f.settings_policy,
    f.settings_token,
    Open { seed: ref(0) },
    policy,
    tx,
  )
}

fn burn(p: ByteArray, tx: Transaction) -> Bool {
  treasury.treasury.mint(f.settings_policy, f.settings_token, Close, p, tx)
}

fn largest_terms() -> TreasuryTerms {
  TreasuryTerms {
    ..terms(),
    members: list.map(list.range(6, 13), position(_, 25)),
    name: replicate_byte(64, 255),
    purpose: replicate_byte(256, 255),
    offer: replicate_byte(128, 255),
    price: 20 * ada + 7,
  }
}

test open_accepts_eight_members_and_maximum_term_and_byte_lengths() {
  opens(
    opening(
      TreasuryTerms {
        ..largest_terms(),
        vote_window: 604_800_000,
        closes_at: f.creation_start + 31_536_000_000,
      },
    ),
  )
}

test open_accepts_minimum_deposits_and_shortest_term() {
  opens(
    opening(
      TreasuryTerms {
        ..terms(),
        members: [position(6, 4), position(7, 4)],
        max_invoice: 2 * ada,
        spend_limit: 2 * ada,
        price: 2 * ada,
        closes_at: f.funding + 240_000,
      },
    ),
  )
}

test open_requires_a_settings_reference() fail {
  opens(Transaction { ..opening(terms()), reference_inputs: [] })
}

test open_rejects_correct_settings_datum_with_another_nft() fail {
  let tx = opening(terms())
  let i = list.expect_head(tx.reference_inputs)
  let value = assets.from_asset(f.policy, f.settings_token, 1)
    |> assets.add("", "", 5 * ada)
  let other = Input { ..i, output: Output { ..i.output, value } }
  opens(Transaction { ..tx, reference_inputs: [other] })
}

fn pending_rules(current_open: Bool, next_open: Bool) -> Bool {
  let current = ProtocolSettings {
    rules: Rules { ..f.rules(), open: current_open },
  }
  let next: Data = ProtocolSettings {
    rules: Rules { ..f.rules(), open: next_open },
  }
  opens(
    Transaction {
      ..opening(terms()),
      reference_inputs: [f.settings(current, Some(next))],
    },
  )
}

test open_allowed_before_pending_closure() {
  pending_rules(True, False)
}

test open_rejects_pending_permission_while_current_rules_are_closed() fail {
  pending_rules(False, True)
}

test open_requires_the_founders_signature() fail {
  opens(Transaction { ..opening(terms()), extra_signatories: [key(7)] })
}

test open_requires_seed_input() fail {
  let tx = opening(terms())
  let i = list.expect_head(tx.inputs)
  opens(Transaction { ..tx, inputs: [Input { ..i, output_reference: ref(1) }] })
}

test open_rejects_another_script_input() fail {
  let tx = opening(terms())
  let extra = Input {
    output_reference: ref(2),
    output: f.box(f.empty(f.terms()), 40 * ada),
  }
  opens(Transaction { ..tx, inputs: [extra, ..tx.inputs] })
}

test open_rejects_another_mint() fail {
  let tx = opening(terms())
  opens(Transaction { ..tx, mint: assets.add(tx.mint, policy, "other", 1) })
}

test open_rejects_token_named_for_another_seed() fail {
  let tx = opening(terms())
  let mint = assets.from_asset(policy, replicate_byte(32, 42), 1)
  let first = Output {
    ..box(initial(), 40 * ada),
    value: assets.add(mint, "", "", 40 * ada),
  }
  opens(Transaction { ..tx, mint, outputs: [first] })
}

test open_rejects_one_lovelace_missing_from_reserve() fail {
  opens(f.change_output(opening(terms()), 0, f.adjust(_, -1)))
}

test open_rejects_a_prefilled_proposer() fail {
  let next = Treasury { ..initial(), proposers: [key(7)] }
  opens(Transaction { ..opening(terms()), outputs: [box(next, 40 * ada)] })
}

test open_rejects_member_keys_repeated_under_another_stake() fail {
  let alias = Position { refund_to: from_verification_key(key(6)), units: 75 }
  opens(opening(TreasuryTerms { ..terms(), members: [position(6, 25), alias] }))
}

test open_rejects_nine_members() fail {
  let members = list.map(list.range(6, 14), position(_, 25))
  opens(opening(TreasuryTerms { ..terms(), members }))
}

test open_rejects_another_members_deposit_one_lovelace_short() fail {
  let members = [position(6, 30), position(7, 1)]
  opens(opening(TreasuryTerms { ..terms(), members, unit_price: 3_999_999 }))
}

test open_rejects_more_than_a_billion_units_even_below_target_limit() fail {
  let members = [position(6, 500_000_000), position(7, 500_000_001)]
  opens(opening(TreasuryTerms { ..terms(), members, unit_price: 1 }))
}

test open_rejects_excessive_target() fail {
  opens(opening(TreasuryTerms { ..terms(), unit_price: 1_000_000_000_001 }))
}

test open_rejects_invoice_ceiling_one_lovelace_over_quarter() fail {
  opens(opening(TreasuryTerms { ..terms(), max_invoice: 25 * ada + 1 }))
}

test open_rejects_spending_limit_one_lovelace_over_half() fail {
  opens(opening(TreasuryTerms { ..terms(), spend_limit: 50 * ada + 1 }))
}

test open_rejects_spending_limit_below_invoice_ceiling() fail {
  opens(opening(TreasuryTerms { ..terms(), spend_limit: 25 * ada - 1 }))
}

test open_rejects_end_exactly_at_funding_deadline() fail {
  opens(
    Transaction {
      ..opening(terms()),
      validity_range: f.creation_range(f.funding),
    },
  )
}

test open_rejects_missing_lower_bound() fail {
  opens(
    Transaction {
      ..opening(terms()),
      validity_range: entirely_before(f.funding - 1),
    },
  )
}

test open_rejects_empty_validity_interval() fail {
  opens(
    Transaction {
      ..opening(terms()),
      validity_range: f.creation_range(f.creation_start),
    },
  )
}

test open_rejects_term_one_ms_short_of_voting_and_proposal_windows() fail {
  opens(opening(TreasuryTerms { ..terms(), closes_at: f.funding + 239_999 }))
}

test open_rejects_vote_window_one_ms_too_short() fail {
  opens(opening(TreasuryTerms { ..terms(), vote_window: 119_999 }))
}

test open_rejects_term_one_ms_over_a_year() fail {
  opens(
    opening(
      TreasuryTerms { ..terms(), closes_at: f.creation_start + 31_536_000_001 },
    ),
  )
}

type Step {
  treasury: Treasury,
  action: Action,
  tx: Transaction,
}

fn step(
  treasury: Treasury,
  balance: Int,
  action: Action,
  outputs: List<Output>,
  range: Interval,
  signers: List<ByteArray>,
) -> Step {
  let total = list.foldl(
    outputs,
    0,
    fn(o, n) { n + assets.lovelace_of(o.value) },
  )
  let redeemer: Data = action
  let close: Data = Close
  Step {
    treasury,
    action,
    tx: Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(1), output: box(treasury, balance) },
        Input {
          output_reference: ref(2),
          output: payout(wallet(90), total - balance + 12 * ada),
        },
      ],
      outputs: list.concat(outputs, [payout(wallet(90), 10 * ada)]),
      fee: 2 * ada,
      validity_range: range,
      extra_signatories: signers,
      mint: if action == Settle {
        assets.from_asset(policy, f.name, -1)
      } else {
        assets.zero
      },
      redeemers: [
        Pair(Spend(ref(1)), redeemer),
        ..if action == Settle {
          [Pair(Mint(policy), close)]
        } else {
          []
        }
      ],
    },
  }
}

fn run(s: Step) -> Bool {
  treasury.treasury.spend(
    f.settings_policy,
    f.settings_token,
    Some(s.treasury),
    s.action,
    ref(1),
    s.tx,
  )
}

fn at_time(s: Step, range: Interval) -> Bool {
  run(Step { ..s, tx: Transaction { ..s.tx, validity_range: range } })
}

fn signed(s: Step, who: Int) -> Bool {
  run(Step { ..s, tx: Transaction { ..s.tx, extra_signatories: [key(who)] } })
}

fn changed(s: Step, index: Int, edit: fn(Output) -> Output) -> Bool {
  run(Step { ..s, tx: f.change_output(s.tx, index, edit) })
}

fn join() -> Step {
  step(
    initial(),
    40 * ada,
    Join { member: key(7) },
    [box(funded(), 115 * ada)],
    entirely_before(f.funding),
    [key(7)],
  )
}

fn buy(t: Treasury, balance: Int) -> Step {
  let next = Treasury { ..t, sales: t.sales + 1 }
  step(
    t,
    balance,
    Buy,
    [box(next, balance + t.terms.price)],
    entirely_before(t.terms.closes_at),
    [],
  )
}

fn review() -> Invoice {
  Invoice {
    proposer: key(6),
    recipient: wallet(9),
    title: "Review",
    evidence: "Published report",
    amount: 10 * ada,
    vote_close,
    ballots: [],
  }
}

fn pending(t: Treasury, i: Invoice) -> Treasury {
  Treasury { ..t, proposers: [i.proposer, ..t.proposers], pending: Some(i) }
}

fn propose(t: Treasury, balance: Int, i: Invoice, range: Interval) -> Step {
  let action = Propose {
    proposer: i.proposer,
    recipient: i.recipient,
    title: i.title,
    evidence: i.evidence,
    amount: i.amount,
  }
  step(t, balance, action, [box(pending(t, i), balance)], range, [i.proposer])
}

fn proposal(i: Invoice) -> Step {
  propose(funded(), 115 * ada, i, window(f.funding, end))
}

fn vote(t: Treasury, choice: Ballot, ballots: List<Ballot>) -> Step {
  expect Some(i) = t.pending
  let next = Treasury { ..t, pending: Some(Invoice { ..i, ballots }) }
  let action = Vote { voter: choice.voter, approve: choice.approve }
  let balance = 135 * ada - t.spent
  step(
    t,
    balance,
    action,
    [box(next, balance)],
    entirely_before(i.vote_close),
    [choice.voter],
  )
}

fn voted(ballots: List<Ballot>) -> Treasury {
  pending(sold(), Invoice { ..review(), ballots })
}

fn resolve(t: Treasury, balance: Int, paid: Bool) -> Step {
  expect Some(i) = t.pending
  let amount = if paid {
    i.amount
  } else {
    0
  }
  let next = Treasury { ..t, pending: None, spent: t.spent + amount }
  let payments = if paid {
    [payout(i.recipient, amount)]
  } else {
    []
  }
  step(
    t,
    balance,
    Resolve,
    [box(next, balance - amount), ..payments],
    after(i.vote_close),
    [],
  )
}

fn settle(t: Treasury, balance: Int, start: Int, shares: List<Output>) -> Step {
  step(
    t,
    balance,
    Settle,
    [payout(wallet(6), 15 * ada), ..shares],
    after(start),
    [],
  )
}

fn paid() -> Treasury {
  Treasury { ..sold(), spent: 10 * ada, proposers: [key(6)] }
}

fn second() -> Invoice {
  Invoice {
    ..review(),
    proposer: key(7),
    title: "Update",
    amount: 15 * ada,
    vote_close: expiry,
  }
}

fn finish() -> Step {
  let t = Treasury { ..paid(), proposers: [key(7), key(6)] }
  settle(
    t,
    125 * ada,
    expiry,
    [payout(wallet(6), 27_500_000), payout(wallet(7), 82_500_000)],
  )
}

fn follows(previous: Transaction, steps: List<Step>) -> Bool {
  when steps is {
    [] -> burn(policy, previous)
    [s, ..rest] -> and {
        list.expect_head(previous.outputs) == list.expect_head(s.tx.inputs).output,
        run(s),
        follows(s.tx, rest),
      }
  }
}

test worked_example_sells_during_review_replaces_vote_pays_once_and_returns_net_shares() {
  let start = opening(terms())
  let no = ballot(6, False)
  let yes = ballot(6, True)
  let majority = ballot(7, True)
  let invoice = second()
  let last = pending(paid(), Invoice { ..invoice, ballots: [majority] })
  opens(start) && follows(
    start,
    [
      join(),
      proposal(review()),
      buy(pending(funded(), review()), 115 * ada),
      vote(voted([]), no, [no]),
      vote(voted([no]), majority, [majority, no]),
      vote(voted([majority, no]), yes, [yes, majority]),
      resolve(voted([yes, majority]), 135 * ada, True),
      propose(
        paid(),
        125 * ada,
        invoice,
        window(expiry - 120_001, expiry - 120_000),
      ),
      vote(pending(paid(), invoice), majority, [majority]),
      resolve(last, 125 * ada, False),
      finish(),
    ],
  )
}

test join_requires_the_named_members_signature() fail {
  signed(join(), 6)
}

test join_rejects_one_ms_late() fail {
  at_time(join(), entirely_before(f.funding + 1))
}

test join_requires_full_deposit() fail {
  changed(join(), 0, f.adjust(_, -1))
}

test join_rejects_founder_joining_again() fail {
  let next = Treasury { ..initial(), joined: [key(6), key(6)] }
  run(
    step(
      initial(),
      40 * ada,
      Join { member: key(6) },
      [box(next, 65 * ada)],
      entirely_before(f.funding),
      [key(6)],
    ),
  )
}

test join_rejects_an_outsider_paying_another_members_price() fail {
  let next = Treasury { ..initial(), joined: [key(8), key(6)] }
  run(
    step(
      initial(),
      40 * ada,
      Join { member: key(8) },
      [box(next, 115 * ada)],
      entirely_before(f.funding),
      [key(8)],
    ),
  )
}

test spend_rejects_two_treasury_inputs_sharing_one_continuation() fail {
  let s = join()
  let value = assets.from_asset(policy, replicate_byte(32, 42), 1)
    |> assets.add("", "", 40 * ada)
  let other = Input {
    output_reference: ref(4),
    output: Output { ..box(initial(), 40 * ada), value },
  }
  run(Step { ..s, tx: Transaction { ..s.tx, inputs: [other, ..s.tx.inputs] } })
}

fn changed_input(edit: fn(Output) -> Output) -> Bool {
  let s = join()
  expect [i, ..rest] = s.tx.inputs
  let inputs = [Input { ..i, output: edit(i.output) }, ..rest]
  run(Step { ..s, tx: Transaction { ..s.tx, inputs } })
}

test spend_rejects_input_with_wrong_token_policy() fail {
  let value = assets.from_lovelace(40 * ada) |> assets.add(f.policy, f.name, 1)
  changed_input(fn(o) { Output { ..o, value } })
}

test spend_rejects_input_without_token() fail {
  changed_input(fn(o) { Output { ..o, value: assets.from_lovelace(40 * ada) } })
}

test spend_rejects_underfunded_input() fail {
  changed_input(f.adjust(_, -1))
}

test spend_rejects_minting_during_join() fail {
  let s = join()
  run(
    Step {
      ..s,
      tx: Transaction { ..s.tx, mint: assets.from_asset(f.policy, f.name, 1) },
    },
  )
}

test spend_rejects_reference_script_on_continuation() fail {
  changed(join(), 0, f.with_script)
}

test buy_requires_full_funding() fail {
  run(buy(initial(), 40 * ada))
}

test buy_rejects_short_payment() fail {
  changed(buy(funded(), 115 * ada), 0, f.adjust(_, -1))
}

test buy_rejects_changing_the_price() fail {
  let next = Treasury {
    ..sold(),
    terms: TreasuryTerms { ..terms(), price: 2 * ada },
  }
  changed(
    buy(funded(), 115 * ada),
    0,
    fn(o) { Output { ..o, datum: InlineDatum(next) } },
  )
}

test buy_rejects_one_ms_past_expiry() fail {
  at_time(buy(funded(), 115 * ada), entirely_before(expiry + 1))
}

test buy_accepts_receipts_exactly_at_limit() {
  run(buy(Treasury { ..funded(), sales: 4_999_999 }, 100_000_095 * ada))
}

test buy_rejects_receipts_above_limit() fail {
  run(buy(Treasury { ..funded(), sales: 5_000_000 }, 100_000_115 * ada))
}

test propose_requires_full_funding() fail {
  run(propose(initial(), 40 * ada, review(), window(f.funding, end)))
}

test propose_requires_the_proposers_signature() fail {
  signed(proposal(review()), 7)
}

test propose_requires_membership_even_with_signature() fail {
  run(proposal(Invoice { ..review(), proposer: key(8) }))
}

test propose_rejects_a_member_with_another_stake_credential_as_recipient() fail {
  run(
    proposal(Invoice { ..review(), recipient: from_verification_key(key(7)) }),
  )
}

test propose_rejects_script_payment() fail {
  run(proposal(Invoice { ..review(), recipient: from_script(f.policy) }))
}

test propose_rejects_overwriting_an_open_invoice() fail {
  let i = Invoice { ..review(), proposer: key(7) }
  run(propose(voted([]), 135 * ada, i, window(f.funding, end)))
}

test propose_rejects_reuse_of_slot_after_rejection() fail {
  let t = Treasury { ..funded(), proposers: [key(6)] }
  let i = Invoice { ..review(), vote_close: expiry }
  run(propose(t, 115 * ada, i, window(expiry - 240_000, expiry - 120_000)))
}

test propose_permits_non_utf8_title_and_evidence_at_byte_limits() {
  run(
    proposal(
      Invoice {
        ..review(),
        title: replicate_byte(128, 255),
        evidence: replicate_byte(128, 254),
        amount: 2 * ada,
      },
    ),
  )
}

test propose_rejects_missing_evidence() fail {
  run(proposal(Invoice { ..review(), evidence: "" }))
}

test propose_rejects_oversized_title() fail {
  run(proposal(Invoice { ..review(), title: replicate_byte(129, 255) }))
}

test propose_rejects_amount_one_lovelace_below_minimum() fail {
  run(proposal(Invoice { ..review(), amount: 2 * ada - 1 }))
}

test propose_rejects_amount_one_lovelace_above_invoice_limit() fail {
  run(proposal(Invoice { ..review(), amount: 25 * ada + 1 }))
}

fn another(amount: Int) -> Step {
  let i = Invoice { ..second(), amount }
  propose(paid(), 125 * ada, i, window(expiry - 240_000, expiry - 120_000))
}

test propose_accepts_last_lovelace_of_lifetime_budget() {
  run(another(20 * ada))
}

test propose_rejects_one_lovelace_over_lifetime_budget_even_after_sale() fail {
  run(another(20 * ada + 1))
}

test propose_cannot_shorten_voting_by_one_ms() fail {
  run(proposal(Invoice { ..review(), vote_close: vote_close - 1 }))
}

test propose_rejects_prefilled_votes() fail {
  run(proposal(Invoice { ..review(), ballots: [ballot(6, True)] }))
}

test propose_rejects_window_one_ms_too_long() fail {
  at_time(proposal(review()), window(f.funding - 1, end))
}

test propose_rejects_empty_window() fail {
  at_time(proposal(review()), window(end, end))
}

test propose_rejects_vote_ending_one_ms_past_expiry() fail {
  let i = Invoice { ..review(), vote_close: expiry + 1 }
  run(
    propose(funded(), 115 * ada, i, window(expiry - 120_000, expiry - 119_999)),
  )
}

fn first_vote() -> Step {
  let yes = ballot(6, True)
  vote(voted([]), yes, [yes])
}

test vote_requires_the_voters_signature() fail {
  signed(first_vote(), 7)
}

test vote_rejects_signed_outsider_ballot() fail {
  let outsider = ballot(8, True)
  run(vote(voted([]), outsider, [outsider]))
}

test vote_rejects_one_ms_late() fail {
  at_time(first_vote(), entirely_before(vote_close + 1))
}

test vote_rejects_retaining_old_ballot() fail {
  let old = ballot(6, True)
  let no = ballot(6, False)
  run(vote(voted([old]), no, [no, old]))
}

test vote_rejects_removing_another_members_ballot() fail {
  let yes = ballot(6, True)
  run(vote(voted([ballot(7, False)]), yes, [yes]))
}

test vote_rejects_different_choice_in_datum() fail {
  run(vote(voted([]), ballot(6, False), [ballot(6, True)]))
}

fn approved() -> Step {
  resolve(voted([ballot(6, True), ballot(7, True)]), 135 * ada, True)
}

test resolve_rejects_one_ms_before_vote_close() fail {
  at_time(approved(), after(vote_close - 1))
}

test resolve_rejects_payment_on_one_supermajority_key() fail {
  run(resolve(voted([ballot(7, True)]), 135 * ada, True))
}

fn settle_ninety(s: Step, t: Treasury) -> Bool {
  let shares = [payout(wallet(6), 22_500_000), payout(wallet(7), 67_500_000)]
  run(s) && follows(s.tx, [settle(t, 105 * ada, expiry, shares)])
}

test resolve_without_sales_pays_from_deposits_and_settles_the_reduced_balance() {
  let i = Invoice { ..review(), ballots: [ballot(6, True), ballot(7, True)] }
  let s = resolve(pending(funded(), i), 115 * ada, True)
  settle_ninety(s, Treasury { ..paid(), sales: 0 })
}

test resolve_adds_second_approved_invoice_to_spent_before_settlement() {
  let i = Invoice {
    ..second(),
    amount: 20 * ada,
    ballots: [ballot(6, True), ballot(7, True)],
  }
  let s = resolve(pending(paid(), i), 125 * ada, True)
  let t = Treasury { ..sold(), proposers: [key(7), key(6)], spent: 30 * ada }
  settle_ninety(s, t)
}

fn split_vote(second_units: Int) -> Treasury {
  let members = [
    position(6, 25),
    position(7, second_units),
    position(8, 75 - second_units),
  ]
  Treasury {
    ..voted([ballot(6, True), ballot(7, True)]),
    terms: TreasuryTerms { ..terms(), members },
    joined: [key(8), key(7), key(6)],
  }
}

test resolve_counts_abstentions_against_approval_and_clears_tie() {
  run(resolve(split_vote(25), 135 * ada, False))
}

test resolve_rejects_tie_payment() fail {
  run(resolve(split_vote(25), 135 * ada, True))
}

test resolve_pays_two_keys_one_unit_over_half() {
  run(resolve(split_vote(26), 135 * ada, True))
}

test resolve_cannot_skip_approved_payment() fail {
  run(resolve(split_vote(26), 135 * ada, False))
}

test resolve_can_include_sender_funded_payment_after_rejection() {
  let rejected = Treasury { ..sold(), proposers: [key(6)] }
  run(
    step(
      voted([]),
      135 * ada,
      Resolve,
      [box(rejected, 135 * ada), payout(wallet(9), 10 * ada)],
      after(vote_close),
      [],
    ),
  )
}

test resolve_must_retain_proposer_history_after_rejection() fail {
  run(
    step(
      voted([]),
      135 * ada,
      Resolve,
      [box(sold(), 135 * ada)],
      after(vote_close),
      [],
    ),
  )
}

test resolve_rejects_recipient_with_same_payment_key_but_different_stake() fail {
  changed(
    approved(),
    1,
    fn(o) { Output { ..o, address: from_verification_key(key(9)) } },
  )
}

test resolve_rejects_one_lovelace_short() fail {
  changed(approved(), 1, f.adjust(_, -1))
}

test resolve_rejects_payout_with_datum() fail {
  changed(approved(), 1, f.with_datum)
}

test resolve_requires_exact_treasury_delta() fail {
  changed(approved(), 0, f.adjust(_, -1))
}

fn eight() -> Treasury {
  let ids = list.range(6, 13)
  let keys = list.map(ids, key)
  let invoice = Invoice {
    ..review(),
    recipient: wallet(30),
    amount: 25 * ada,
    vote_close: expiry,
    title: replicate_byte(128, 255),
    evidence: replicate_byte(128, 255),
    ballots: list.map(ids, ballot(_, True)),
  }
  Treasury {
    ..sold(),
    terms: largest_terms(),
    joined: list.reverse(keys),
    proposers: keys,
    pending: Some(invoice),
  }
}

fn rounded() -> Step {
  let cleared = Treasury { ..eight(), pending: None, spent: 25 * ada }
  let first_seven = list.map(
    list.range(6, 12),
    fn(i) { payout(wallet(i), 24_375_000) },
  )
  // 195,000,007 lovelace split equally, all seven leftover lovelace go to member eight.
  let shares = list.concat(first_seven, [payout(wallet(13), 24_375_007)])
  settle(cleared, 210_000_007, expiry + 1, shares)
}

test resolve_after_expiry_pays_at_ceiling_with_eight_approvals_then_settles_dust() {
  let s = resolve(eight(), 235_000_007, True)
  at_time(s, after(expiry + 1)) && follows(s.tx, [rounded()])
}

test settle_rejects_rounding_dust_going_to_an_earlier_member() fail {
  let s = rounded()
  let tx = f.change_output(s.tx, 1, f.adjust(_, 7))
    |> f.change_output(8, f.adjust(_, -7))
  run(Step { ..s, tx })
}

fn partial() -> Step {
  let members = [
    position(6, 25),
    position(7, 50),
    position(8, 15),
    position(9, 10),
  ]
  let t = Treasury {
    ..initial(),
    terms: TreasuryTerms { ..terms(), members },
    joined: [key(8), key(6)],
  }
  settle(
    t,
    55 * ada,
    f.funding,
    [payout(wallet(6), 25 * ada), payout(wallet(8), 15 * ada)],
  )
}

test failed_funding_returns_only_joined_deposits_in_terms_order_at_deadline() {
  let s = partial()
  run(s) && burn(policy, s.tx)
}

test failed_funding_returns_founders_deposit_and_reserve_separately() {
  run(settle(initial(), 40 * ada, f.funding, [payout(wallet(6), 25 * ada)]))
}

test failed_funding_rejects_one_ms_early() fail {
  at_time(partial(), after(f.funding - 1))
}

test failed_funding_rejects_refund_to_an_absent_member() fail {
  changed(partial(), 2, fn(o) { Output { ..o, address: wallet(7) } })
}

test failed_funding_rejects_omitting_last_joined_member() fail {
  let s = partial()
  run(
    Step {
      ..s,
      tx: Transaction { ..s.tx, outputs: list.take(s.tx.outputs, 2) },
    },
  )
}

test settle_rejects_full_treasury_one_ms_early() fail {
  at_time(finish(), after(expiry - 1))
}

test settle_rejects_unresolved_invoice_even_after_expiry() fail {
  run(
    settle(
      voted([]),
      135 * ada,
      expiry + 1,
      [payout(wallet(6), 30 * ada), payout(wallet(7), 90 * ada)],
    ),
  )
}

test settle_rejects_payment_in_joined_order_instead_of_terms_order() fail {
  let s = finish()
  expect [reserve, a, b, ..change] = s.tx.outputs
  run(
    Step { ..s, tx: Transaction { ..s.tx, outputs: [reserve, b, a, ..change] } },
  )
}

test settle_rejects_redirected_reserve() fail {
  changed(finish(), 0, fn(o) { Output { ..o, address: wallet(7) } })
}

test settle_rejects_reference_script_on_member_output() fail {
  changed(finish(), 1, f.with_script)
}

test settle_rejects_extra_asset_on_member_output() fail {
  changed(finish(), 2, f.foreign)
}

test settle_requires_burn() fail {
  let s = finish()
  run(Step { ..s, tx: Transaction { ..s.tx, mint: assets.zero } })
}

test settle_rejects_burning_another_treasury_token() fail {
  let s = finish()
  let mint = assets.from_asset(policy, replicate_byte(32, 42), -1)
  run(Step { ..s, tx: Transaction { ..s.tx, mint } })
}

test burn_rejects_additional_burn() fail {
  let tx = finish().tx
  burn(
    policy,
    Transaction { ..tx, mint: assets.add(tx.mint, policy, "other", -1) },
  )
}

test burn_rejects_wrong_policy() fail {
  burn(f.policy, finish().tx)
}

test burn_rejects_positive_mint() fail {
  burn(policy, opening(terms()))
}
