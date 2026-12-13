use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/authorization.{is_authorized}

pub const token = "KadoTreasury"

pub const floor = 4_000_000

pub type Rules {
  signers: List<VerificationKeyHash>,
  recovery: Address,
  start: Int,
  period: Int,
  expiry: Int,
  ceiling: Int,
  allowance: Int,
}

pub type State {
  rules: Rules,
  window: Int,
  used: Int,
  revision: Int,
  paused: Bool,
}

pub type Identity {
  Open
  Burn
}

pub type Action {
  Add
  Toggle
  Release {
    source: OutputReference,
    amount: Int,
    payee: Address,
    intent: ByteArray,
    deadline: Int,
  }
  Close
}

fn valid_address(a: Address) -> Bool {
  expect VerificationKey(key) = a.payment_credential
  bytearray.length(key) == 28 && when a.stake_credential is {
    None -> True
    Some(Inline(VerificationKey(stake))) -> bytearray.length(stake) == 28
    Some(Inline(Script(stake))) -> bytearray.length(stake) == 28
    _ -> False
  }
}

fn valid_rules(p: Rules) -> Bool {
  and {
    when p.signers is {
      [_] -> True
      [a, b, c] -> a != b && b != c && a != c
      _ -> False
    },
    list.all(p.signers, fn(key) { bytearray.length(key) == 28 }),
    valid_address(p.recovery),
    p.start >= 0,
    p.period >= 60_000,
    p.period <= 31 * 86_400_000,
    p.expiry >= p.start + p.period,
    p.expiry <= 253_402_300_799_999,
    p.ceiling > 0,
    p.ceiling <= p.allowance,
    p.allowance <= 45_000_000_000_000_000,
  }
}

fn authorized(tx: Transaction, p: Rules) -> Bool {
  let signed = fn(key) {
    is_authorized(VerificationKey(key), tx.extra_signatories, tx.withdrawals)
  }
  when p.signers is {
    [a] -> signed(a)
    [a, b, c] -> {
      let x = signed(a)
      let y = signed(b)
      let z = signed(c)
      x && y || x && z || y && z
    }
    _ -> False
  }
}

fn plain(output: Output, to: Address, value: Int) -> Bool {
  and {
    output.address == to,
    output.datum == NoDatum,
    output.reference_script == None,
    output.value == assets.from_lovelace(value),
  }
}

fn clean(
  tx: Transaction,
  p: Rules,
  own: Option<OutputReference>,
  rest: List<Output>,
) -> Bool {
  expect [first, ..others] = list.filter(
    tx.inputs,
    fn(i) { Some(i.output_reference) != own },
  )
  let payer = first.output.address
  expect VerificationKey(k) = payer.payment_credential
  let simple = fn(i: Input) {
    plain(i.output, payer, assets.lovelace_of(i.output.value))
  }
  and {
    list.has(p.signers, k),
    list.has(tx.extra_signatories, k),
    simple(first),
    list.all(others, simple),
    when rest is {
      [] -> True
      [change] -> plain(change, payer, assets.lovelace_of(change.value))
      _ -> False
    },
    tx.reference_inputs == [],
    tx.withdrawals == [],
    tx.certificates == [],
    tx.votes == [],
    tx.proposal_procedures == [],
    tx.treasury_donation == None,
    tx.current_treasury_amount == None,
    tx.fee > 0 && tx.fee <= 2_000_000,
  }
}

fn authentic(output: Output, policy: PolicyId) -> Bool {
  and {
    output.address == address.from_script(policy),
    output.reference_script == None,
    assets.has_nft_strict(output.value, policy, token),
    assets.lovelace_of(output.value) >= floor,
  }
}

fn locked(output: Output, policy: PolicyId, expected: State) -> Bool {
  expect InlineDatum(datum) = output.datum
  let data: Data = expected
  authentic(output, policy) && datum == data
}

validator treasury(seed: OutputReference, rules: Rules) {
  mint(action: Identity, policy: PolicyId, tx: Transaction) {
    when action is {
      Open -> {
        expect [out, ..rest] = tx.outputs
        let initial = State {
          rules,
          window: 0,
          used: 0,
          revision: 0,
          paused: False,
        }
        and {
          valid_rules(rules),
          authorized(tx, rules),
          transaction.find_input(tx.inputs, seed) != None,
          tx.mint == assets.from_asset(policy, token, 1),
          assets.lovelace_of(out.value) > floor,
          locked(out, policy, initial),
          clean(tx, rules, None, rest),
        }
      }
      Burn -> {
        // A canonical script input also executes the Close branch below.
        expect [input] = list.filter(
          tx.inputs,
          fn(i) { i.output.address == address.from_script(policy) },
        )
        authentic(input.output, policy) && tx.mint == assets.from_asset(
          policy,
          token,
          -1,
        )
      }
    }
  }

  spend(
    datum: Option<State>,
    action: Action,
    own: OutputReference,
    tx: Transaction,
  ) {
    expect Some(old) = datum
    expect Some(input) = transaction.find_input(tx.inputs, own)
    expect Script(policy) = input.output.address.payment_credential
    expect locked(input.output, policy, old)
    expect old.rules == rules && authorized(tx, rules)
    let principal = assets.lovelace_of(input.output.value)
    expect [out, ..rest] = tx.outputs
    let balance = assets.lovelace_of(out.value)
    let next = State { ..old, revision: old.revision + 1 }
    expect
      tx.mint == when action is {
        Close -> assets.from_asset(policy, token, -1)
        _ -> assets.zero
      }
    when action is {
      Add -> and {
          balance > principal,
          locked(out, policy, next),
          clean(tx, rules, Some(own), rest),
        }
      Toggle -> and {
          balance == principal,
          locked(out, policy, State { ..next, paused: !old.paused }),
          clean(tx, rules, Some(own), rest),
        }
      Close -> and {
          plain(out, rules.recovery, principal),
          clean(tx, rules, Some(own), rest),
        }
      Release { source, amount, payee, intent, deadline } -> {
        // State is output 0 and the unique approved payment is output 1.
        expect [payment, ..change] = rest
        expect Finite(lo) = tx.validity_range.lower_bound.bound_type
        expect Finite(hi) = tx.validity_range.upper_bound.bound_type
        let index = ( lo - rules.start ) / rules.period
        let used = if index == old.window {
          old.used + amount
        } else {
          amount
        }
        and {
          !old.paused,
          source == own,
          bytearray.length(intent) == 32,
          tx.validity_range.lower_bound.is_inclusive,
          !tx.validity_range.upper_bound.is_inclusive,
          lo >= rules.start && hi > lo,
          hi <= rules.expiry && hi <= deadline,
          hi <= rules.start + ( index + 1 ) * rules.period,
          index >= old.window,
          amount > 0 && amount <= rules.ceiling && used <= rules.allowance,
          balance == principal - amount,
          locked(out, policy, State { ..next, window: index, used }),
          valid_address(payee),
          plain(payment, payee, amount),
          clean(tx, rules, Some(own), change),
        }
      }
    }
  }

  else(_) {
    fail
  }
}
