use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{
  Address, Inline, Pointer, Script, VerificationKey, from_script,
}
use cardano/assets.{PolicyId, from_asset, has_nft_strict, lovelace_of}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/settings/types.{SettingsDatum}
use offer
use shared_types.{
  Pending, Permit, Pool, Window, floor, owner_paid, price, script_inputs,
  signed_by, token, within,
}

pub type MintAction {
  Open { out_ix: Int }
  Burn
}

pub type PoolAction {
  Withdraw { amount: Int, out_ix: Int, pay_ix: Int }
  Revoke { permit_index: Int, out_ix: Int }
  Authorize {
    permit_index: Int,
    period_index: Int,
    out_ix: Int,
    pending_ix: Int,
  }
  Close { pay_ix: Int }
}

// Keep destinations and timestamps bounded so the fixed floor covers both permits.
const last_supported_time = 253_402_300_799_999

fn price_matches(tx: Transaction, policy: PolicyId, amount: Int) -> Bool {
  expect [offer_input] = list.filter(
    tx.reference_inputs,
    fn(input) {
      input.output.address.payment_credential == Script(policy) && has_nft_strict(
        input.output.value,
        policy,
        offer.token,
      )
    },
  )
  expect InlineDatum(data) = offer_input.output.datum
  expect settings: SettingsDatum = data
  expect current: Int = settings.current
  current == amount
}

fn valid_recipient(recipient: Address, merchant: VerificationKeyHash) -> Bool {
  bytearray.length(merchant) == 28 && recipient.payment_credential == VerificationKey(
    merchant,
  ) && when recipient.stake_credential is {
    None -> True
    Some(Inline(VerificationKey(key))) -> bytearray.length(key) == 28
    Some(Inline(Script(hash))) -> bytearray.length(hash) == 28
    Some(Pointer { .. }) -> False
  }
}

fn valid_permit(
  tx: Transaction,
  owner: VerificationKeyHash,
  permit: Permit,
) -> Bool {
  expect [a, b, c] = permit.windows
  and {
    permit.merchant != owner,
    valid_recipient(permit.recipient, permit.merchant),
    permit.amount == price,
    permit.next == 0,
    !permit.revoked,
    a.start >= 0,
    a.start < a.end,
    a.end <= b.start,
    b.start < b.end,
    b.end <= c.start,
    c.start < c.end,
    c.end <= last_supported_time,
    price_matches(tx, permit.policy, permit.amount),
  }
}

fn initial_pool(
  tx: Transaction,
  owner: VerificationKeyHash,
  state: Pool,
) -> Bool {
  state.owner == owner && state.floor == floor && when state.permits is {
    [first] -> valid_permit(tx, owner, first)
    [first, second] -> and {
        first.merchant != second.merchant,
        first.policy != second.policy,
        valid_permit(tx, owner, first),
        valid_permit(tx, owner, second),
      }
    _ -> False
  }
}

fn is_pool_output(output: Output, policy: PolicyId) -> Bool {
  output.address == from_script(policy) && has_nft_strict(
    output.value,
    policy,
    token,
  ) && output.reference_script == None
}

fn continuation(
  tx: Transaction,
  out_ix: Int,
  policy: PolicyId,
  remaining: Int,
  state: Pool,
) -> Bool {
  expect Some(output) = list.at(tx.outputs, out_ix)
  expect InlineDatum(data) = output.datum
  let expected: Data = state
  and {
    is_pool_output(output, policy),
    lovelace_of(output.value) == remaining,
    remaining >= state.floor,
    data == expected,
  }
}

fn update_permit(state: Pool, index: Int, updated: Permit) -> Pool {
  Pool {
    ..state,
    permits: list.indexed_map(
      state.permits,
      fn(i, permit) {
        if i == index {
          updated
        } else {
          permit
        }
      },
    ),
  }
}

validator shared_pool(
  seed: OutputReference,
  owner: VerificationKeyHash,
  pending_hash: ScriptHash,
) {
  mint(action: MintAction, policy: PolicyId, tx: Transaction) {
    expect signed_by(tx, owner)
    when action is {
      Open { out_ix } -> {
        expect Some(seed_input) = find_input(tx.inputs, seed)
        expect Some(output) = list.at(tx.outputs, out_ix)
        expect InlineDatum(data) = output.datum
        expect state: Pool = data
        and {
          seed_input.output.address.payment_credential == VerificationKey(owner),
          script_inputs(tx) == [],
          tx.mint == from_asset(policy, token, 1),
          is_pool_output(output, policy),
          lovelace_of(output.value) > floor,
          initial_pool(tx, owner, state),
        }
      }
      Burn -> {
        // The ledger also runs the spending branch, where only Close accepts the burn.
        expect [input] = script_inputs(tx)
        tx.mint == from_asset(policy, token, -1) && is_pool_output(
          input.output,
          policy,
        )
      }
    }
  }

  spend(
    datum: Option<Pool>,
    action: PoolAction,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(state) = datum
    expect [input] = script_inputs(tx)
    expect input.output_reference == own
    expect Script(policy) = input.output.address.payment_credential
    expect is_pool_output(input.output, policy)
    expect state.owner == owner && state.floor == floor
    let balance = lovelace_of(input.output.value)
    expect balance >= state.floor
    expect
      tx.mint == when action is {
        Close { .. } -> from_asset(policy, token, -1)
        _ -> assets.zero
      }

    when action is {
      Close { pay_ix } -> {
        expect Some(payment) = list.at(tx.outputs, pay_ix)
        and {
          signed_by(tx, owner),
          owner_paid(payment, owner, balance),
        }
      }
      Withdraw { amount, out_ix, pay_ix } -> {
        expect Some(payment) = list.at(tx.outputs, pay_ix)
        and {
          signed_by(tx, owner),
          amount > 0,
          continuation(tx, out_ix, policy, balance - amount, state),
          owner_paid(payment, owner, amount),
        }
      }
      Revoke { permit_index, out_ix } -> {
        expect Some(permit) = list.at(state.permits, permit_index)
        and {
          signed_by(tx, owner),
          !permit.revoked,
          continuation(
            tx,
            out_ix,
            policy,
            balance,
            update_permit(
              state,
              permit_index,
              Permit { ..permit, revoked: True },
            ),
          ),
        }
      }
      Authorize { permit_index, period_index, out_ix, pending_ix } -> {
        expect Some(permit) = list.at(state.permits, permit_index)
        expect Some(Window { start, end }) = list.at(
          permit.windows,
          period_index,
        )
        expect Some(output) = list.at(tx.outputs, pending_ix)
        expect InlineDatum(data) = output.datum
        let expected: Data = Pending {
          owner,
          merchant: permit.merchant,
          recipient: permit.recipient,
          source: own,
          permit_index,
          period_index,
          start,
          end,
          amount: permit.amount,
        }
        and {
          !permit.revoked,
          period_index >= permit.next,
          signed_by(tx, permit.merchant),
          within(tx.validity_range, start, end),
          price_matches(tx, permit.policy, permit.amount),
          continuation(
            tx,
            out_ix,
            policy,
            balance - permit.amount,
            update_permit(
              state,
              permit_index,
              Permit { ..permit, next: period_index + 1 },
            ),
          ),
          output.address == from_script(pending_hash),
          output.reference_script == None,
          output.value == assets.from_lovelace(permit.amount),
          data == expected,
        }
      }
    }
  }

  else(_) {
    fail
  }
}
