use aiken/builtin.{length_of_bytearray}
use aiken/interval.{Finite, IntervalBound}
use aiken/math
use campaign/terms.{text_fits, upper_end} as campaign_terms
use campaign/types.{Rules} as campaign_types
use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/transaction.{ValidityRange}
use venture/types.{VentureTerms}

pub const max_value = 100_000_000_000_000

pub const max_time = 9_007_199_254_740_991

const year = 31_536_000_000

pub fn bounds(range: ValidityRange) -> (Int, Int) {
  expect IntervalBound { bound_type: Finite(start), is_inclusive: True } = range.lower_bound
  let end = upper_end(range)
  expect start > 0 && start < end && end - start <= 21_600_000
  (start, end)
}

// A campaign fee may also be collected at a script payment credential.
fn valid_hash(credential: Credential) -> Bool {
  when credential is {
    VerificationKey(hash) | Script(hash) -> length_of_bytearray(hash) == 28
  }
}

fn fee_destination(address: Address) -> Bool {
  valid_hash(address.payment_credential) && when address.stake_credential is {
    None -> True
    Some(Inline(credential)) -> valid_hash(credential)
    _ -> False
  }
}

pub fn valid(t: VentureTerms, rules: Rules, range: ValidityRange) -> Bool {
  let (start, end) = bounds(range)
  and {
    rules.open,
    text_fits(t.title, 64),
    text_fits(t.brief, 384),
    text_fits(t.offer, 128),
    t.goal >= 2 && t.goal <= 7 && t.goal <= rules.max_contributors,
    t.unit_price >= 2_000_000 && t.unit_price * t.goal <= max_value,
    t.minimum_yes * 2 > t.goal && t.minimum_yes <= t.goal,
    t.quorum == math.max(2, rules.min_quorum) && t.quorum <= t.minimum_yes,
    end < t.funding_deadline && t.funding_deadline < t.delivery_deadline,
    t.vote_close >= t.delivery_deadline + 120_000 && t.vote_close <= start + year,
    t.sale_window >= 120_000 && t.sale_window <= year,
    t.vote_close + t.sale_window <= max_time,
    t.per_sale >= t.goal * 2_000_000,
    t.price - t.per_sale >= 2_000_000 && t.price <= max_value,
    t.fee == rules.fee && t.fee >= 0 && t.fee <= 500,
    t.fee_to == rules.fee_to && fee_destination(t.fee_to),
  }
}
