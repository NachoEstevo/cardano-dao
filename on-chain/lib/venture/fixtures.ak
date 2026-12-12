use aiken/collection/list
use aiken/interval.{Interval}
use campaign/fixtures.{ada, key, payout, position, ref, wallet} as f
use campaign/types.{Position, ProtocolSettings, Rules} as campaign_types
use cardano/address.{VerificationKey, from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Mint, Output, Spend, Transaction, placeholder,
}
use club/fixtures.{ballot, window}
use club/types.{Ballot} as club_types
use venture/types.{
  Action, Back, Buy, Close, Deliver, Open, Resolve, Settle, Venture,
  VentureTerms, Vote,
}

pub const policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const vote_close = 1_800_010_120_000

pub const sales_close = 1_800_010_241_000

pub fn terms() -> VentureTerms {
  VentureTerms {
    title: "Reports",
    brief: "Release a report generator.",
    developer: wallet(1),
    goal: 5,
    unit_price: 25 * ada,
    minimum_yes: 4,
    quorum: 2,
    funding_deadline: f.funding,
    delivery_deadline: f.first_deadline,
    vote_close,
    offer: "One report",
    price: 100 * ada,
    per_sale: 40 * ada,
    sale_window: 120_000,
    fee: 200,
    fee_to: wallet(5),
  }
}

pub fn initial() -> Venture {
  Venture {
    terms: terms(),
    positions: [],
    evidence: None,
    ballots: [],
    sales_close: None,
    sales: 0,
  }
}

pub fn box(state: Venture, balance: Int) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(balance) |> assets.add(policy, f.name, 1),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn opening(t: VentureTerms, rules: Rules) -> Transaction {
  let action: Data = Open { seed: ref(0) }
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: ref(0), output: payout(wallet(1), 17 * ada) },
    ],
    reference_inputs: [f.settings(ProtocolSettings { rules }, None)],
    outputs: [box(Venture { ..initial(), terms: t }, 15 * ada)],
    validity_range: f.creation_range(f.funding - 1),
    extra_signatories: [key(1)],
    mint: assets.from_asset(policy, f.name, 1),
    redeemers: [Pair(Mint(policy), action)],
    fee: 2 * ada,
  }
}

pub type Step {
  state: Venture,
  action: Action,
  tx: Transaction,
}

fn balance(state: Venture) -> Int {
  when state.sales_close is {
    Some(_) -> 15 * ada + state.sales * state.terms.per_sale
    None ->
      list.foldl(
        state.positions,
        15 * ada,
        fn(p, n) { n + p.units * state.terms.unit_price },
      )
  }
}

fn step(
  state: Venture,
  action: Action,
  next: Option<Venture>,
  payouts: List<Output>,
  range: Interval,
  signers: List<ByteArray>,
) -> Step {
  let locked = balance(state)
  let first = when next is {
    Some(updated) -> box(updated, balance(updated))
    None -> payout(state.terms.developer, 15 * ada)
  }
  let outputs = [first, ..payouts]
  let total = list.foldl(
    outputs,
    0,
    fn(o, n) { n + assets.lovelace_of(o.value) },
  )
  let redeemer: Data = action
  let close: Data = Close
  Step {
    state,
    action,
    tx: Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(1), output: box(state, locked) },
        Input {
          output_reference: ref(2),
          output: payout(wallet(90), total - locked + 12 * ada),
        },
      ],
      outputs: list.concat(outputs, [payout(wallet(90), 10 * ada)]),
      fee: 2 * ada,
      validity_range: range,
      extra_signatories: signers,
      mint: if next == None {
        assets.from_asset(policy, f.name, -1)
      } else {
        assets.zero
      },
      redeemers: [
        Pair(Spend(ref(1)), redeemer),
        ..if next == None {
          [Pair(Mint(policy), close)]
        } else {
          []
        }
      ],
    },
  }
}

pub fn back(state: Venture, position: Position) -> Step {
  let Position { refund_to, units } = position
  let signer = when refund_to.payment_credential is {
    VerificationKey(k) -> k
    _ -> key(6)
  }
  let next = Venture {
    ..state,
    positions: list.concat(state.positions, [position]),
  }
  step(
    state,
    Back { refund_to, units },
    Some(next),
    [],
    window(f.funding - 1000, f.funding),
    [signer],
  )
}

pub fn funded() -> Venture {
  Venture {
    ..initial(),
    positions: [position(6, 1), position(7, 3), position(8, 1)],
  }
}

pub fn deliver(state: Venture, evidence: ByteArray) -> Step {
  let next = Venture { ..state, evidence: Some(evidence) }
  step(
    state,
    Deliver { evidence },
    Some(next),
    [],
    window(f.funding, f.first_deadline),
    [key(1)],
  )
}

pub fn voted(ballots: List<Ballot>) -> Venture {
  Venture { ..funded(), evidence: Some(f.note), ballots }
}

pub fn vote(state: Venture, choice: Ballot, ballots: List<Ballot>) -> Step {
  let Ballot { voter, approve } = choice
  let next = Venture { ..state, ballots }
  step(
    state,
    Vote { voter, approve },
    Some(next),
    [],
    window(f.first_deadline, vote_close),
    [voter],
  )
}

pub fn approved() -> Venture {
  voted([ballot(7, True), ballot(6, True)])
}

pub fn refund(state: Venture, start: Int) -> Step {
  let outputs = list.map(
    state.positions,
    fn(p) { payout(p.refund_to, p.units * state.terms.unit_price) },
  )
  step(state, Resolve, None, outputs, window(start, start + 1000), [])
}

pub fn release(state: Venture, deadline: Int, payments: List<Output>) -> Step {
  let next = Venture { ..state, sales_close: Some(deadline) }
  step(
    state,
    Resolve,
    Some(next),
    payments,
    window(vote_close, vote_close + 1000),
    [],
  )
}

pub fn payments() -> List<Output> {
  [
    payout(wallet(1), 98 * ada),
    payout(wallet(5), 2 * ada),
    payout(wallet(8), 25 * ada),
  ]
}

pub fn example() -> Step {
  release(approved(), sales_close, payments())
}

pub fn market(sales: Int) -> Venture {
  Venture { ..approved(), sales_close: Some(sales_close), sales }
}

pub fn buy(state: Venture) -> Step {
  let next = Venture { ..state, sales: state.sales + 1 }
  let outputs = [payout(wallet(1), 60 * ada)]
  step(
    state,
    Buy { buyer: key(9) },
    Some(next),
    outputs,
    window(sales_close - 1000, sales_close),
    [key(9)],
  )
}

pub fn settle(state: Venture, shares: List<Output>) -> Step {
  step(state, Settle, None, shares, window(sales_close, sales_close + 1000), [])
}

pub fn finish() -> Step {
  settle(market(1), [payout(wallet(6), 10 * ada), payout(wallet(7), 30 * ada)])
}
