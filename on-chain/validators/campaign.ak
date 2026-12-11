use campaign/state
use campaign/types.{Action, Campaign, Close, Create, Mint, ProtocolSettings}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/utils.{get_settings_datum}

validator campaign(settings_policy: PolicyId, settings_token: AssetName) {
  mint(action: Mint, policy: PolicyId, tx: Transaction) {
    when action is {
      Create { seed } -> {
        let settings = get_settings_datum(tx, settings_policy, settings_token)
        expect current: ProtocolSettings = settings.current
        state.create(seed, policy, current.rules, tx)
      }
      Close -> state.burn(policy, tx)
    }
  }

  spend(
    datum: Option<Campaign>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(campaign) = datum
    state.spend(campaign, action, own_ref, tx)
  }

  else(_) {
    fail
  }
}
