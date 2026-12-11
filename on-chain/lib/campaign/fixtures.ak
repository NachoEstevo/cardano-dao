use aiken/builtin.{integer_to_bytearray}
use aiken/collection/list
use aiken/interval.{Interval, after, entirely_before, intersection}
use campaign/types.{
  Action, Campaign, Contribute, Milestone, Pay, Position, ProtocolSettings,
  Refund, Rules, Terms,
}
use cardano/address.{
  Address, VerificationKey, from_script, from_verification_key,
  with_delegation_key,
}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Mint, NoDatum, Output, OutputReference, Spend, Transaction,
  placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types

// The published seed vector is independent of the minting implementation.
pub const name =
  #"a2e5e227858e84f1a8f9b0c1246e6cbc9336d707d43ba43d0e1cb7c51c45f4c9"

pub const policy = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const settings_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const settings_token = "settings"

pub const note = "delivery"

pub const ada = 1_000_000

pub const creation_start = 1_799_999_940_000

pub const funding = 1_800_000_000_000

pub const first_deadline = 1_800_010_000_000

pub const second_deadline = 1_800_020_000_000

pub fn key(n: Int) -> ByteArray {
  integer_to_bytearray(True, 28, n)
}

pub fn wallet(n: Int) -> Address {
  from_verification_key(key(n)) |> with_delegation_key(key(n + 100))
}

pub fn ref(ix: Int) -> OutputReference {
  OutputReference { transaction_id: placeholder.id, output_index: ix }
}

pub fn terms() -> Terms {
  Terms {
    title: "Water",
    brief: "Build and test a pump.",
    developer: wallet(1),
    sponsor: wallet(2),
    reserve: 40 * ada,
    approvers: [key(3), key(4)],
    quorum: 2,
    goal: 100,
    minimum: 2,
    funding_deadline: funding,
    milestones: [
      Milestone { unit_price: 3 * ada, deadline: first_deadline },
      Milestone { unit_price: 7 * ada, deadline: second_deadline },
    ],
    fee: 200,
    fee_to: wallet(5),
  }
}

pub fn rules() -> Rules {
  Rules {
    open: True,
    min_quorum: 2,
    max_contributors: 50,
    fee: 200,
    fee_to: wallet(5),
  }
}

pub fn position(who: Int, units: Int) -> Position {
  Position { refund_to: wallet(who), units }
}

pub fn example(bruno: Int, evidence: List<ByteArray>) -> Campaign {
  Campaign {
    terms: terms(),
    positions: [position(6, 25), position(7, bruno)],
    evidence,
  }
}

pub fn empty(t: Terms) -> Campaign {
  Campaign { terms: t, positions: [], evidence: [] }
}

pub fn payout(who: Address, amount: Int) -> Output {
  Output {
    address: who,
    value: assets.from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

pub fn box(state: Campaign, amount: Int) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_asset(policy, name, 1) |> assets.add("", "", amount),
    datum: InlineDatum(state),
    reference_script: None,
  }
}

pub fn settings(current: Data, next: Option<Data>) -> Input {
  let out = payout(from_script(settings_policy), 5 * ada)
  Input {
    output_reference: ref(7),
    output: Output {
      ..out,
      value: assets.add(out.value, settings_policy, settings_token, 1),
      datum: InlineDatum(
        SettingsDatum {
          current,
          next,
          next_apply: if next == None {
            None
          } else {
            Some(funding)
          },
        },
      ),
    },
  }
}

pub fn creation_range(end: Int) -> Interval {
  intersection(after(creation_start), entirely_before(end))
}

pub fn create(t: Terms, r: Rules) -> Transaction {
  let redeemer: Data = types.Create { seed: ref(0) }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: ref(0),
        output: payout(wallet(90), t.reserve + 2 * ada),
      },
    ],
    reference_inputs: [settings(ProtocolSettings { rules: r }, None)],
    outputs: [box(empty(t), t.reserve)],
    validity_range: creation_range(funding - 1000),
    extra_signatories: [key(2)],
    mint: assets.from_asset(policy, name, 1),
    redeemers: [Pair(Mint(policy), redeemer)],
    fee: 2 * ada,
  }
}

pub type Case {
  state: Campaign,
  action: Action,
  tx: Transaction,
}

fn backed(state: Campaign) -> Int {
  let unpaid = list.drop(state.terms.milestones, list.length(state.evidence))
  let rate = list.foldl(unpaid, 0, fn(m, total) { total + m.unit_price })
  let sold = list.foldl(state.positions, 0, fn(p, total) { total + p.units })
  state.terms.reserve + sold * rate
}

fn spending(
  state: Campaign,
  action: Action,
  outputs: List<Output>,
  closes: Bool,
  range: Interval,
  signers: List<ByteArray>,
) -> Case {
  let balance = backed(state)
  let out_total = list.foldl(
    outputs,
    0,
    fn(o, total) { total + assets.lovelace_of(o.value) },
  )
  let payer = wallet(90)
  let mint = if closes {
    assets.from_asset(policy, name, -1)
  } else {
    assets.zero
  }
  let spend_redeemer: Data = action
  let close_redeemer: Data = types.Close
  let redeemers = [
    Pair(Spend(ref(1)), spend_redeemer),
    ..if closes {
      [Pair(Mint(policy), close_redeemer)]
    } else {
      []
    }
  ]
  let anchor = payout(from_script(policy), 100 * ada)
  Case {
    state,
    action,
    tx: Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(1), output: box(state, balance) },
        Input {
          output_reference: ref(2),
          output: payout(payer, out_total - balance + 12 * ada),
        },
      ],
      reference_inputs: [
        Input {
          output_reference: ref(3),
          output: Output { ..anchor, reference_script: Some(policy) },
        },
      ],
      outputs: list.concat(outputs, [payout(payer, 10 * ada)]),
      fee: 2 * ada,
      validity_range: range,
      extra_signatories: signers,
      mint,
      redeemers,
    },
  }
}

pub fn contribute(
  state: Campaign,
  who: Address,
  units: Int,
  next_positions: List<Position>,
) -> Case {
  let next = Campaign { ..state, positions: next_positions }
  let signer = when who.payment_credential is {
    VerificationKey(k) -> k
    _ -> key(6)
  }
  // Use the requested deposit even for a zero or oversubscribed purchase test.
  let price = list.foldl(
    state.terms.milestones,
    0,
    fn(m, sum) { sum + m.unit_price },
  )
  spending(
    state,
    Contribute { refund_to: who, units },
    [box(next, backed(state) + units * price)],
    False,
    entirely_before(state.terms.funding_deadline),
    [signer],
  )
}

pub fn purchase() -> Case {
  contribute(empty(terms()), wallet(6), 25, [position(6, 25)])
}

pub fn pay(
  state: Campaign,
  evidence: ByteArray,
  developer: Int,
  fee: Int,
) -> Case {
  let paid = list.length(state.evidence)
  let last = paid + 1 == list.length(state.terms.milestones)
  let first = if last {
    payout(state.terms.sponsor, state.terms.reserve)
  } else {
    box(
      Campaign { ..state, evidence: list.concat(state.evidence, [evidence]) },
      backed(state) - developer - fee,
    )
  }
  let fee_outputs = if fee == 0 {
    []
  } else {
    [payout(state.terms.fee_to, fee)]
  }
  spending(
    state,
    Pay { evidence },
    [first, payout(state.terms.developer, developer), ..fee_outputs],
    last,
    entirely_before(list.expect_at(state.terms.milestones, paid).deadline),
    state.terms.approvers,
  )
}

pub fn payment() -> Case {
  pay(example(75, []), note, 294 * ada, 6 * ada)
}

pub fn last_payment() -> Case {
  pay(example(75, [note]), "complete", 686 * ada, 14 * ada)
}

pub fn refund(state: Campaign, payouts: List<Output>, start: Int) -> Case {
  spending(
    state,
    Refund,
    [payout(state.terms.sponsor, state.terms.reserve), ..payouts],
    True,
    after(start),
    [],
  )
}

pub fn cancelled() -> Case {
  refund(
    example(75, [note]),
    [payout(wallet(6), 175 * ada), payout(wallet(7), 525 * ada)],
    second_deadline,
  )
}

pub fn with_tx(c: Case, tx: Transaction) -> Case {
  Case { ..c, tx }
}

pub fn at_time(c: Case, range: Interval) -> Case {
  with_tx(c, Transaction { ..c.tx, validity_range: range })
}

pub fn signed(c: Case, by: List<ByteArray>) -> Case {
  with_tx(c, Transaction { ..c.tx, extra_signatories: by })
}

pub fn with_mint(c: Case, mint: assets.Assets) -> Case {
  with_tx(c, Transaction { ..c.tx, mint })
}

pub fn change_output(
  tx: Transaction,
  index: Int,
  change: fn(Output) -> Output,
) -> Transaction {
  Transaction {
    ..tx,
    outputs: list.indexed_map(
      tx.outputs,
      fn(i, o) {
        if i == index {
          change(o)
        } else {
          o
        }
      },
    ),
  }
}

pub fn at_output(c: Case, ix: Int, change: fn(Output) -> Output) -> Case {
  with_tx(c, change_output(c.tx, ix, change))
}

pub fn adjust(o: Output, delta: Int) -> Output {
  Output { ..o, value: assets.add(o.value, "", "", delta) }
}

pub fn foreign(o: Output) -> Output {
  Output { ..o, value: assets.add(o.value, settings_policy, "other", 1) }
}

pub fn with_script(o: Output) -> Output {
  Output { ..o, reference_script: Some(settings_policy) }
}

pub fn with_datum(o: Output) -> Output {
  Output { ..o, datum: InlineDatum(42) }
}

pub fn with_state(o: Output, change: fn(Campaign) -> Campaign) -> Output {
  expect InlineDatum(raw) = o.datum
  expect state: Campaign = raw
  Output { ..o, datum: InlineDatum(change(state)) }
}
