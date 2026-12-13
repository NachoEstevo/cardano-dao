use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{Script, VerificationKey, from_verification_key}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use contracts_library/authorization.{is_authorized}
use contracts_library/settings/types.{SettingsDatum}
use offer

// One UTxO per fixed-price renewal. These are direct ADA payments, not card holds.
pub type Cycle {
  owner: VerificationKeyHash,
  merchant: VerificationKeyHash,
  policy: PolicyId,
  amount: Int,
  start: Int,
  end: Int,
}

pub type Action {
  Collect
  Reclaim
}

fn active_price(policy: PolicyId, tx: Transaction) -> Int {
  expect [ref] = list.filter(
    tx.reference_inputs,
    fn(i) {
      i.output.address.payment_credential == Script(policy) && assets.has_nft_strict(
        i.output.value,
        policy,
        offer.token,
      )
    },
  )
  expect InlineDatum(raw) = ref.output.datum
  expect settings: SettingsDatum = raw
  expect price: Int = settings.current
  price
}

validator cycle {
  spend(
    datum: Option<Cycle>,
    action: Action,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(c) = datum
    let range = tx.validity_range
    when action is {
      Collect -> {
        // Never let the same payment satisfy two different script inputs.
        expect [input] = list.filter(
          tx.inputs,
          fn(i) {
            when i.output.address.payment_credential is {
              Script(_) -> True
              VerificationKey(_) -> False
            }
          },
        )
        let value = assets.from_lovelace(c.amount)
        and {
          input.output_reference == own,
          c.amount > 0,
          input.output.value == value,
          c.owner != c.merchant,
          is_authorized(
            VerificationKey(c.merchant),
            tx.extra_signatories,
            tx.withdrawals,
          ),
          !interval.is_empty(range),
          interval.is_entirely_after(range, c.start - 1),
          interval.is_entirely_before(range, c.end),
          active_price(c.policy, tx) == c.amount,
          list.any(
            tx.outputs,
            fn(o) {
              o.address == from_verification_key(c.merchant) && o.value == value
            },
          ),
        }
      }
      Reclaim -> and {
          is_authorized(
            VerificationKey(c.owner),
            tx.extra_signatories,
            tx.withdrawals,
          ),
          or {
            interval.is_entirely_before(range, c.start),
            interval.is_entirely_after(range, c.end - 1),
          },
        }
    }
  }

  else(_) {
    fail
  }
}
