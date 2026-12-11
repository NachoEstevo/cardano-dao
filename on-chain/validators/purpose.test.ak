use campaign
use campaign/fixtures as f
use cardano/address.{Script}
use cardano/certificate.{RetireStakePool}
use cardano/governance.{NicePoll, ProposalProcedure, StakePool}
use cardano/script_context.{
  Proposing, Publishing, ScriptContext, ScriptInfo, Voting, Withdrawing,
}

fn dispatch(info: ScriptInfo) -> Bool {
  let ctx = ScriptContext { transaction: f.cancelled().tx, redeemer: 0, info }
  campaign.campaign.else(f.settings_policy, f.settings_token, ctx)
}

test campaign_fails_for_withdrawal() fail {
  dispatch(Withdrawing(Script(f.policy)))
}

test campaign_fails_for_certificate() fail {
  dispatch(
    Publishing {
      at: 0,
      certificate: RetireStakePool { stake_pool: f.key(1), at_epoch: 2 },
    },
  )
}

test campaign_fails_for_voting() fail {
  dispatch(Voting(StakePool(f.key(3))))
}

test campaign_fails_for_proposal() fail {
  dispatch(
    Proposing {
      at: 0,
      proposal_procedure: ProposalProcedure {
        deposit: 2 * f.ada,
        return_address: Script(f.policy),
        governance_action: NicePoll,
      },
    },
  )
}
