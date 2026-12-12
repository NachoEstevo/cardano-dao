use aiken/collection/list
use aiken/interval.{Interval, after, entirely_before, intersection}
use campaign/fixtures.{ada, key, payout, ref, wallet} as f
use cardano/address.{from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Mint, Output, Spend, Transaction, placeholder,
}
use club/types.{Action, Ballot, Buy, Close, Club, ClubTerms, Open, Settle, Vote}

pub const policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

// The independent seed vector for ref(1) from create.test.ak.
pub const name =
  #"da70525853b6f5dac364301858843c66014bd58ae1571249d409cb9cdb12392a"

pub const sales_close = 1_800_021_000_000

pub const vote_close = 1_800_021_120_000

pub fn window(start: Int, end: Int) -> Interval {
  intersection(after(start), entirely_before(end))
}

pub fn source() -> Output {
  list.expect_head(f.payment().tx.outputs)
}

pub fn terms() -> ClubTerms {
  ClubTerms {
    campaign_id: f.name,
    developer: wallet(1),
    members: [f.position(6, 25), f.position(7, 75)],
    offer: "Hosted installation",
    price: 100 * ada,
    per_sale: 40 * ada,
    proposal: "Publish a compatibility report",
    beneficiary: wallet(8),
    grant: 10 * ada,
    sales_close,
    vote_close,
  }
}

pub fn empty() -> Club {
  Club { terms: terms(), sales: 0, ballots: [] }
}

pub fn sold(ballots: List<Ballot>) -> Club {
  Club { terms: terms(), sales: 1, ballots }
}

pub fn ballot(who: Int, approve: Bool) -> Ballot {
  Ballot { voter: key(who), approve }
}

pub fn box(state: Club, balance: Int) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_asset(policy, name, 1) |> assets.add("", "", balance),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn opening(project: Output, state: Club) -> Transaction {
  let action: Data = Open { seed: ref(1) }
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: ref(1), output: payout(wallet(90), 12 * ada) },
    ],
    reference_inputs: [Input { output_reference: ref(2), output: project }],
    outputs: [box(state, 10 * ada)],
    validity_range: window(f.first_deadline, f.second_deadline),
    extra_signatories: [key(1)],
    mint: assets.from_asset(policy, name, 1),
    redeemers: [Pair(Mint(policy), action)],
    fee: 2 * ada,
  }
}

pub type Case {
  state: Club,
  action: Action,
  tx: Transaction,
}

fn spending(
  state: Club,
  action: Action,
  outputs: List<Output>,
  range: Interval,
  signers: List<ByteArray>,
) -> Case {
  let balance = 10 * ada + state.sales * state.terms.per_sale
  let payment = if action == Buy {
    state.terms.price
  } else {
    0
  }
  let redeemer: Data = action
  let burn: Data = Close
  Case {
    state,
    action,
    tx: Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(3), output: box(state, balance) },
        Input {
          output_reference: ref(4),
          output: payout(wallet(90), payment + 12 * ada),
        },
      ],
      outputs: list.concat(outputs, [payout(wallet(90), 10 * ada)]),
      fee: 2 * ada,
      validity_range: range,
      extra_signatories: signers,
      mint: if action == Settle {
        assets.from_asset(policy, name, -1)
      } else {
        assets.zero
      },
      redeemers: [
        Pair(Spend(ref(3)), redeemer),
        ..if action == Settle {
          [Pair(Mint(policy), burn)]
        } else {
          []
        }
      ],
    },
  }
}

pub fn buy(state: Club, next: Club, balance: Int) -> Case {
  spending(
    state,
    Buy,
    [box(next, balance), payout(wallet(1), 60 * ada)],
    entirely_before(sales_close),
    [],
  )
}

pub fn purchase() -> Case {
  buy(empty(), sold([]), 50 * ada)
}

pub fn voting(state: Club, choice: Ballot, ballots: List<Ballot>) -> Case {
  spending(
    state,
    Vote { voter: choice.voter, approve: choice.approve },
    [box(Club { ..state, ballots }, 50 * ada)],
    window(sales_close, vote_close),
    [choice.voter],
  )
}

pub fn settlement(state: Club, payments: List<Output>) -> Case {
  spending(
    state,
    Settle,
    [payout(wallet(1), 10 * ada), ..payments],
    after(vote_close),
    [],
  )
}

pub fn approved_payments() -> List<Output> {
  [
    payout(wallet(8), 10 * ada),
    payout(wallet(6), 7_500_000),
    payout(wallet(7), 22_500_000),
  ]
}

pub fn full_shares() -> List<Output> {
  [payout(wallet(6), 10 * ada), payout(wallet(7), 30 * ada)]
}

pub fn approved() -> Case {
  settlement(sold([ballot(6, True), ballot(7, True)]), approved_payments())
}
