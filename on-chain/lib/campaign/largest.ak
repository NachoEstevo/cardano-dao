use aiken/builtin.{replicate_byte, serialise_data}
use aiken/collection/list
use aiken/interval
use campaign/fixtures.{Case} as f
use campaign/types.{Campaign, Milestone, Terms}

pub type Sample {
  LastContribute
  ThirdPay
  LastPay
  DueRefund
  EarlyRefund
  FirstDueRefund
  FirstEarlyRefund
}

pub fn terms() -> Terms {
  Terms {
    ..f.terms(),
    title: replicate_byte(64, 65),
    brief: replicate_byte(1000, 66),
    minimum: 100_000_000,
    goal: 5_000_000_000,
    reserve: 10_000_000_000,
    approvers: list.map(list.range(3, 7), f.key),
    quorum: 5,
    fee: 500,
    milestones: list.map(
      list.range(1, 4),
      fn(i) {
        Milestone { unit_price: 2_000_000, deadline: f.funding + i * 1_000_000 }
      },
    ),
  }
}

pub fn scenario(sample: Sample) -> Case {
  let t = terms()
  let positions = list.map(
    list.range(31, 80),
    fn(i) { f.position(i, t.minimum) },
  )
  let paid = when sample is {
    LastContribute | FirstDueRefund | FirstEarlyRefund -> 0
    ThirdPay -> 2
    LastPay | DueRefund | EarlyRefund -> 3
  }
  let state = Campaign {
    terms: t,
    positions,
    evidence: list.map(list.range(1, paid), fn(i) { replicate_byte(128, i) }),
  }
  when sample is {
    LastContribute ->
      f.contribute(
        Campaign { ..state, positions: list.take(positions, 49) },
        f.wallet(80),
        t.minimum,
        positions,
      )
    ThirdPay | LastPay ->
      f.pay(
        state,
        replicate_byte(128, paid + 1),
        9_500_000_000_000_000,
        500_000_000_000_000,
      )
    _ -> {
      let deadline = list.expect_at(t.milestones, paid).deadline
      let payouts = list.map(
        positions,
        fn(p) { f.payout(p.refund_to, 200_000_000_000_000 * ( 4 - paid )) },
      )
      let c = f.refund(state, payouts, deadline)
      if sample == EarlyRefund || sample == FirstEarlyRefund {
        f.signed(f.at_time(c, interval.after(deadline - 1000)), t.approvers)
      } else {
        c
      }
    }
  }
}

// Export the same transactions to the Conway wire-size and execution-budget check.
pub fn transaction_cbor(sample: Sample) -> ByteArray {
  serialise_data(scenario(sample).tx)
}

pub fn one_unit_refund(reserve: Int) -> Case {
  let t = Terms { ..terms(), reserve, goal: 1, minimum: 1 }
  let state = Campaign {
    terms: t,
    positions: [f.position(31, 1)],
    evidence: [replicate_byte(128, 1), replicate_byte(128, 2)],
  }
  f.refund(
    state,
    [f.payout(f.wallet(31), 4_000_000)],
    list.expect_at(t.milestones, 2).deadline,
  )
}

// Compare two possible third payments and a due refund from the same output.
pub fn reserve_example(reserve: Int) -> ByteArray {
  let refund = one_unit_refund(reserve)
  let payment_output = fn(note) {
    list.expect_head(f.pay(refund.state, note, 2_000_000, 0).tx.outputs)
  }
  serialise_data(
    (
      f.box(f.empty(refund.state.terms), reserve),
      payment_output(replicate_byte(128, 3)),
      payment_output(f.note),
      refund.tx,
    ),
  )
}
