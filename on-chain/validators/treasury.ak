use campaign/types.{ProtocolSettings} as campaign_types
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use treasury/state
use treasury/types.{Action, Close, Mint, Open, Treasury}

validator treasury(settings_policy: PolicyId, settings_token: AssetName) {
  mint(action: Mint, policy: PolicyId, tx: Transaction) {
    when action is {
      Open { seed } -> {
        let settings = get_settings_datum(tx, settings_policy, settings_token)
        expect current: ProtocolSettings = settings.current
        state.open(seed, policy, current.rules, tx)
      }
      Close -> state.burn(policy, tx)
    }
  }

  spend(
    datum: Option<Treasury>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(treasury) = datum
    state.spend(treasury, action, own_ref, tx)
  }

  else(_) {
    fail
  }
}
