use aiken/interval.{Interval}
use cardano/address.{Address}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use treasury.{
  Action, Add, Burn, Close, Open, Release, Rules, State, Toggle, floor, token,
}

const a = #"11111111111111111111111111111111111111111111111111111111"

const b = #"22222222222222222222222222222222222222222222222222222222"

const c = #"33333333333333333333333333333333333333333333333333333333"

const vendor = #"44444444444444444444444444444444444444444444444444444444"

const policy = #"55555555555555555555555555555555555555555555555555555555"

const digest =
  #"6666666666666666666666666666666666666666666666666666666666666666"

const seed = OutputReference { transaction_id: digest, output_index: 0 }

const own = OutputReference { transaction_id: digest, output_index: 1 }

const fees = OutputReference { transaction_id: digest, output_index: 2 }

const ada = 1_000_000

const principal = 4700 * ada + floor

fn addr(key: ByteArray) -> Address {
  address.from_verification_key(key)
}

fn rules() -> Rules {
  Rules {
    signers: [a, b, c],
    recovery: addr(a),
    start: 120_000,
    period: 600_000,
    expiry: 1_920_000,
    ceiling: 1000 * ada,
    allowance: 1000 * ada,
  }
}

fn state() -> State {
  State {
    rules: rules(),
    window: 0,
    used: 300 * ada,
    revision: 1,
    paused: False,
  }
}

fn plain(to: Address, n: Int) -> Output {
  Output {
    address: to,
    value: assets.from_lovelace(n),
    datum: NoDatum,
    reference_script: None,
  }
}

fn locked(s: State, n: Int) -> Output {
  Output {
    ..plain(address.from_script(policy), n),
    value: assets.from_lovelace(n) |> assets.add(policy, token, 1),
    datum: InlineDatum(s),
  }
}

fn during(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: interval.after(lo).lower_bound,
    upper_bound: interval.entirely_before(hi).upper_bound,
  }
}

fn open(p: Rules) -> Transaction {
  let s = State { ..state(), rules: p, used: 0, revision: 0 }
  Transaction {
    ..transaction.placeholder,
    fee: 500_000,
    inputs: [
      Input {
        output_reference: seed,
        output: plain(addr(a), principal + 500_000),
      },
    ],
    outputs: [locked(s, principal)],
    extra_signatories: [a, b],
    mint: assets.from_asset(policy, token, 1),
  }
}

fn mint(p: Rules, tx: Transaction) -> Bool {
  treasury.treasury.mint(seed, p, Open, policy, tx)
}

fn base(s: State) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    fee: 500_000,
    inputs: [
      Input { output_reference: own, output: locked(s, principal) },
      Input { output_reference: fees, output: plain(addr(a), 10 * ada) },
    ],
    extra_signatories: [a, c],
    validity_range: during(120_000, 720_000),
  }
}

fn change() -> Output {
  plain(addr(a), 9_500_000)
}

fn spending(s: State, action: Action, tx: Transaction) -> Bool {
  treasury.treasury.spend(seed, s.rules, Some(s), action, own, tx)
}

fn release(n: Int) -> Action {
  Release {
    source: own,
    amount: n,
    payee: addr(vendor),
    intent: digest,
    deadline: 1_920_000,
  }
}

fn next(s: State, n: Int) -> Output {
  locked(
    State { ..s, revision: s.revision + 1, used: s.used + n },
    principal - n,
  )
}

fn pay(s: State, n: Int) -> Transaction {
  Transaction {
    ..base(s),
    outputs: [next(s, n), plain(addr(vendor), n), change()],
  }
}

fn evaluate(s: State, n: Int) -> Bool {
  spending(s, release(n), pay(s, n))
}

test open_company() {
  mint(rules(), open(rules()))
}

test duplicate_authority() fail {
  let p = Rules { ..rules(), signers: [a, a, b] }
  expect mint(p, open(p))
  True
}

test unsupported_quorum() fail {
  let p = Rules { ..rules(), signers: [a, b] }
  expect mint(p, open(p))
  True
}

test seed_absent() fail {
  expect treasury.treasury.mint(fees, rules(), Open, policy, open(rules()))
  True
}

test repeated_key_is_not_quorum() fail {
  expect
    mint(rules(), Transaction { ..open(rules()), extra_signatories: [a, a] })
  True
}

test additional_mint_fails() fail {
  let tx = open(rules())
  expect
    mint(
      rules(),
      Transaction { ..tx, mint: assets.add(tx.mint, b, "unrelated", 1) },
    )
  True
}

test invalid_initial_state() fail {
  expect
    mint(
      rules(),
      Transaction { ..open(rules()), outputs: [locked(state(), principal)] },
    )
  True
}

test one_personal_key_is_sufficient() {
  let p = Rules { ..rules(), signers: [a] }
  let s = State { ..state(), rules: p }
  mint(p, Transaction { ..open(p), extra_signatories: [a] }) && spending(
    s,
    release(ada),
    Transaction { ..pay(s, ada), extra_signatories: [a] },
  )
}

test exact_budget_boundary() {
  evaluate(state(), 700 * ada)
}

test one_lovelace_over_budget() fail {
  expect evaluate(state(), 700 * ada + 1)
  True
}

test over_budget_701() fail {
  expect evaluate(state(), 701 * ada)
  True
}

test over_budget_900() fail {
  expect evaluate(state(), 900 * ada)
  True
}

test same_900_with_1200_allowance() {
  let s = State { ..state(), rules: Rules { ..rules(), allowance: 1200 * ada } }
  evaluate(s, 900 * ada)
}

test single_release_ceiling() fail {
  let s = State { ..state(), rules: Rules { ..rules(), ceiling: 20 * ada } }
  expect evaluate(s, 20 * ada + 1)
  True
}

test one_signature_cannot_spend_company() fail {
  expect
    spending(
      state(),
      release(ada),
      Transaction { ..pay(state(), ada), extra_signatories: [a] },
    )
  True
}

test cannot_pay_more_than_approved() fail {
  let tx = Transaction {
    ..base(state()),
    outputs: [
      next(state(), ada),
      plain(addr(vendor), 2 * ada),
      plain(addr(a), 8_500_000),
    ],
  }
  expect spending(state(), release(ada), tx)
  True
}

test redirected_output() fail {
  let tx = Transaction {
    ..base(state()),
    outputs: [next(state(), ada), plain(addr(c), ada), change()],
  }
  expect spending(state(), release(ada), tx)
  True
}

test redirected_change() fail {
  let tx = Transaction {
    ..base(state()),
    outputs: [
      next(state(), ada),
      plain(addr(vendor), ada),
      plain(addr(c), 9_500_000),
    ],
  }
  expect spending(state(), release(ada), tx)
  True
}

test hidden_output() fail {
  let tx = Transaction {
    ..base(state()),
    outputs: [
      next(state(), ada),
      plain(addr(vendor), ada),
      plain(addr(a), 8_500_000),
      plain(addr(c), ada),
    ],
  }
  expect spending(state(), release(ada), tx)
  True
}

test new_policy_in_continuation() fail {
  let rogue = State { ..state(), rules: Rules { ..rules(), recovery: addr(c) } }
  let tx = Transaction {
    ..base(state()),
    outputs: [next(rogue, ada), plain(addr(vendor), ada), change()],
  }
  expect spending(state(), release(ada), tx)
  True
}

test invalid_amount_in_continuation() fail {
  let rogue = State { ..state(), used: 0 }
  let tx = Transaction {
    ..base(state()),
    outputs: [next(rogue, ada), plain(addr(vendor), ada), change()],
  }
  expect spending(state(), release(ada), tx)
  True
}

test depleted_floor() fail {
  let s = State {
    ..state(),
    rules: Rules { ..rules(), allowance: 10_000 * ada, ceiling: 9_000 * ada },
  }
  expect evaluate(s, 4701 * ada)
  True
}

test mismatched_reference() fail {
  let wrong = Release {
    source: seed,
    amount: ada,
    payee: addr(vendor),
    intent: digest,
    deadline: 720_000,
  }
  expect spending(state(), wrong, pay(state(), ada))
  True
}

test invalid_commitment_length() fail {
  let wrong = Release {
    source: own,
    amount: ada,
    payee: addr(vendor),
    intent: "",
    deadline: 720_000,
  }
  expect spending(state(), wrong, pay(state(), ada))
  True
}

test deadline_before_upper_bound() fail {
  let wrong = Release {
    source: own,
    amount: ada,
    payee: addr(vendor),
    intent: digest,
    deadline: 719_999,
  }
  expect spending(state(), wrong, pay(state(), ada))
  True
}

test crossing_window() fail {
  expect
    spending(
      state(),
      release(ada),
      Transaction {
        ..pay(state(), ada),
        validity_range: during(719_999, 720_001),
      },
    )
  True
}

test unbounded_window() fail {
  expect
    spending(
      state(),
      release(ada),
      Transaction {
        ..pay(state(), ada),
        validity_range: interval.after(120_000),
      },
    )
  True
}

test inclusive_end() fail {
  expect
    spending(
      state(),
      release(ada),
      Transaction {
        ..pay(state(), ada),
        validity_range: interval.between(120_000, 720_000),
      },
    )
  True
}

test rollover_at_boundary() {
  let s = State { ..state(), used: 1_000 * ada }
  let successor = State { ..s, revision: 2, window: 1, used: ada }
  let tx = Transaction {
    ..base(s),
    validity_range: during(720_000, 800_000),
    outputs: [
      locked(successor, principal - ada),
      plain(addr(vendor), ada),
      change(),
    ],
  }
  spending(s, release(ada), tx)
}

test window_cannot_go_backwards() fail {
  expect evaluate(State { ..state(), window: 1 }, ada)
  True
}

test cannot_release_while_paused() fail {
  expect evaluate(State { ..state(), paused: True }, ada)
  True
}

test pause_preserves_allowance() {
  let paused = State { ..state(), paused: True, revision: 2 }
  spending(
    state(),
    Toggle,
    Transaction {
      ..base(state()),
      outputs: [locked(paused, principal), change()],
    },
  )
}

test add_preserves_allowance() {
  let successor = State { ..state(), revision: 2 }
  spending(
    state(),
    Add,
    Transaction {
      ..base(state()),
      outputs: [locked(successor, principal + ada), plain(addr(a), 8_500_000)],
    },
  )
}

test add_cannot_withdraw() fail {
  let successor = State { ..state(), revision: 2 }
  expect
    spending(
      state(),
      Add,
      Transaction {
        ..base(state()),
        outputs: [
          locked(successor, principal - ada),
          plain(addr(a), 10_500_000),
        ],
      },
    )
  True
}

fn closing(s: State) -> Transaction {
  Transaction {
    ..base(s),
    outputs: [plain(addr(a), principal), change()],
    mint: assets.from_asset(policy, token, -1),
  }
}

test can_close_while_paused_after_expiry() {
  let s = State { ..state(), paused: True }
  let tx = Transaction {
    ..closing(s),
    validity_range: interval.after(2_000_000),
  }
  treasury.treasury.mint(seed, s.rules, Burn, policy, tx) && spending(
    s,
    Close,
    tx,
  )
}

test close_to_wrong_recipient() fail {
  expect
    spending(
      state(),
      Close,
      Transaction {
        ..closing(state()),
        outputs: [plain(addr(c), principal), change()],
      },
    )
  True
}

test close_without_burn() fail {
  expect
    spending(
      state(),
      Close,
      Transaction { ..closing(state()), mint: assets.zero },
    )
  True
}

test reference_script_rejected() fail {
  let out = Output { ..next(state(), ada), reference_script: Some(c) }
  expect
    spending(
      state(),
      release(ada),
      Transaction {
        ..base(state()),
        outputs: [out, plain(addr(vendor), ada), change()],
      },
    )
  True
}

test another_script_input_rejected() fail {
  let other = Input {
    output_reference: seed,
    output: plain(address.from_script(b), ada),
  }
  let tx = pay(state(), ada)
  expect
    spending(
      state(),
      release(ada),
      Transaction { ..tx, inputs: [other, ..tx.inputs] },
    )
  True
}

// A new funding period renews the limit, but it cannot unpause the card.
test paused_company_stays_paused_at_rollover() fail {
  let s = State { ..state(), paused: True, used: 1_000 * ada }
  let successor = State { ..s, revision: 2, window: 1, used: ada }
  let tx = Transaction {
    ..base(s),
    validity_range: during(720_000, 800_000),
    outputs: [
      locked(successor, principal - ada),
      plain(addr(vendor), ada),
      change(),
    ],
  }
  expect spending(s, release(ada), tx)
  True
}

// Resuming a card must not replenish this period's allowance.
test resume_cannot_erase_spent_amount() fail {
  let s = State { ..state(), paused: True }
  let reset = State { ..s, paused: False, revision: 2, used: 0 }
  expect
    spending(
      s,
      Toggle,
      Transaction {
        ..base(s),
        outputs: [locked(reset, principal), change()],
      },
    )
  True
}
