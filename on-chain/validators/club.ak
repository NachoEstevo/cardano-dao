use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use club/state
use club/types.{Action, Close, Club, Mint, Open}

validator club(campaign_policy: PolicyId) {
  mint(action: Mint, policy: PolicyId, tx: Transaction) {
    when action is {
      Open { seed } -> state.open(seed, policy, campaign_policy, tx)
      Close -> state.burn(policy, tx)
    }
  }

  spend(
    datum: Option<Club>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(club) = datum
    state.spend(club, action, own_ref, tx)
  }

  else(_) {
    fail
  }
}
