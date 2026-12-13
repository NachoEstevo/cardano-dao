use aiken/collection/list
use cardano/address.{VerificationKey}
use cardano/assets
use cardano/transaction.{OutputReference, Transaction}
use shared_types.{
  Pending, at_or_after, owner_paid, price, script_inputs, signed_by, within,
}

pub type HoldAction {
  Capture { pay_ix: Int }
  Reclaim { pay_ix: Int }
}

validator shared_hold {
  spend(
    datum: Option<Pending>,
    action: HoldAction,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(pending) = datum
    expect [input] = script_inputs(tx)
    expect input.output_reference == own
    expect pending.amount == price
    expect input.output.value == assets.from_lovelace(pending.amount)
    expect assets.is_zero(tx.mint)
    let range = tx.validity_range

    when action is {
      Capture { pay_ix } -> {
        expect Some(payment) = list.at(tx.outputs, pay_ix)
        and {
          pending.owner != pending.merchant,
          pending.recipient.payment_credential == VerificationKey(
            pending.merchant,
          ),
          signed_by(tx, pending.merchant),
          within(range, pending.start, pending.end),
          payment.address == pending.recipient,
          payment.value == input.output.value,
        }
      }
      Reclaim { pay_ix } -> {
        expect Some(payment) = list.at(tx.outputs, pay_ix)
        and {
          signed_by(tx, pending.owner),
          at_or_after(range, pending.end),
          owner_paid(payment, pending.owner, pending.amount),
        }
      }
    }
  }

  else(_) {
    fail
  }
}
