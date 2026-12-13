use aiken/crypto.{VerificationKeyHash}
use cardano/address.{VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/reference.{reference_mint, reference_spend}
use contracts_library/settings/types.{
  MintRedeemer, SettingsDatum, SpendRedeemer,
}

pub const token = "KadoOffer"

// A merchant publishes a price in lovelace. Only the active price counts.
fn valid_price(raw: Data) -> Bool {
  expect price: Int = raw
  price > 0
}

validator offer(seed: OutputReference, merchant: VerificationKeyHash) {
  mint(action: MintRedeemer, policy: PolicyId, tx: Transaction) {
    reference_mint(
      seed,
      VerificationKey(merchant),
      token,
      action,
      policy,
      tx,
      valid_price,
    )
  }

  spend(
    datum: Option<SettingsDatum>,
    action: SpendRedeemer,
    own: OutputReference,
    tx: Transaction,
  ) {
    let auth = VerificationKey(merchant)
    reference_spend(auth, auth, 60_000, datum, action, own, tx, valid_price)
  }

  else(_) {
    fail
  }
}
