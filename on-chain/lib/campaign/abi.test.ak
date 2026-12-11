use aiken/builtin.{b_data, constr_data, i_data, list_data}
use campaign/fixtures as f
use campaign/types.{
  Campaign, Close, Contribute, Create, Pay, ProtocolSettings, Refund, Terms,
}

// These expectations are positional because transaction builders consume Plutus Data.
fn data(value: Data) -> Data {
  value
}

test campaign_fields_match_the_wire_order() {
  let t = Terms { ..f.terms(), minimum: 3 }
  let s = Campaign { ..f.example(75, [f.note]), terms: t }
  let first = constr_data(0, [i_data(3 * f.ada), i_data(f.first_deadline)])
  let second = constr_data(0, [i_data(7 * f.ada), i_data(f.second_deadline)])
  let terms = constr_data(
    0,
    [
      b_data(t.title),
      b_data(t.brief),
      data(f.wallet(1)),
      data(f.wallet(2)),
      i_data(40 * f.ada),
      list_data([b_data(f.key(3)), b_data(f.key(4))]),
      i_data(2),
      i_data(100),
      i_data(3),
      i_data(f.funding),
      list_data([first, second]),
      i_data(200),
      data(f.wallet(5)),
    ],
  )
  let ana = constr_data(0, [data(f.wallet(6)), i_data(25)])
  let bruno = constr_data(0, [data(f.wallet(7)), i_data(75)])
  data(s) == constr_data(
    0,
    [terms, list_data([ana, bruno]), list_data([b_data(f.note)])],
  )
}

test redeemers_match_the_wire_constructors_and_fields() {
  and {
    data(Create { seed: f.ref(0) }) == constr_data(0, [data(f.ref(0))]),
    data(Close) == constr_data(1, []),
    data(Contribute { refund_to: f.wallet(6), units: 25 }) == constr_data(
      0,
      [data(f.wallet(6)), i_data(25)],
    ),
    data(Pay { evidence: f.note }) == constr_data(1, [b_data(f.note)]),
    data(Refund) == constr_data(2, []),
  }
}

test settings_match_the_one_field_wrapper_and_wire_order() {
  let rules = constr_data(
    0,
    [constr_data(1, []), i_data(2), i_data(50), i_data(200), data(f.wallet(5))],
  )
  data(ProtocolSettings { rules: f.rules() }) == constr_data(0, [rules])
}
