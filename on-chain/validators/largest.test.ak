use aiken/collection/list
use campaign
use campaign/fixtures.{Case} as f
use campaign/largest.{
  DueRefund, EarlyRefund, FirstDueRefund, FirstEarlyRefund, LastContribute,
  LastPay, Sample, ThirdPay,
}
use campaign/types.{Close, Create, Rules}

fn spend(c: Case) -> Bool {
  campaign.campaign.spend(
    f.settings_policy,
    f.settings_token,
    Some(c.state),
    c.action,
    f.ref(1),
    c.tx,
  )
}

fn close(sample: Sample) -> Bool {
  let c = largest.scenario(sample)
  spend(c) && campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Close,
    f.policy,
    c.tx,
  )
}

test largest_terms_can_be_created() {
  let tx = f.create(largest.terms(), Rules { ..f.rules(), fee: 500 })
  campaign.campaign.mint(
    f.settings_policy,
    f.settings_token,
    Create { seed: f.ref(0) },
    f.policy,
    tx,
  )
}

test largest_last_contribution() {
  spend(largest.scenario(LastContribute))
}

test largest_third_payment() {
  spend(largest.scenario(ThirdPay))
}

test largest_last_payment_and_burn() {
  close(LastPay)
}

test largest_due_refund_and_burn() {
  close(DueRefund)
}

test largest_early_refund_and_burn() {
  close(EarlyRefund)
}

test largest_due_refund_before_any_payment() {
  close(FirstDueRefund)
}

test largest_early_refund_before_any_payment() {
  close(FirstEarlyRefund)
}

test due_refund_spends_the_one_unit_campaign_at_its_minimum_creation_reserve() {
  spend(largest.one_unit_refund(8_064_010))
}

test refund_rejects_one_lovelace_missing_at_each_of_fifty_positions() {
  let c = largest.scenario(DueRefund)
  list.all(
    list.range(1, 50),
    fn(i) { !spend(f.at_output(c, i, f.adjust(_, -1))) },
  )
}
