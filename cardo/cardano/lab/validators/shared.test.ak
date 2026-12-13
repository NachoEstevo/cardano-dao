use aiken/interval.{Interval}
use cardano/address.{Address}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/settings/types.{SettingsDatum}
use shared_hold.{Capture, HoldAction, Reclaim}
use shared_pool.{Authorize, Burn, Close, Open, PoolAction, Revoke, Withdraw}
use shared_types.{Pending, Permit, Pool, Window, floor}

const owner = #"11111111111111111111111111111111111111111111111111111111"

const editor = #"22222222222222222222222222222222222222222222222222222222"

const music = #"33333333333333333333333333333333333333333333333333333333"

const vault_hash = #"44444444444444444444444444444444444444444444444444444444"

const pending_hash = #"55555555555555555555555555555555555555555555555555555555"

const editor_policy =
  #"66666666666666666666666666666666666666666666666666666666"

const music_policy = #"77777777777777777777777777777777777777777777777777777777"

const transaction_id =
  #"8888888888888888888888888888888888888888888888888888888888888888"

const approval_transaction_id =
  #"9999999999999999999999999999999999999999999999999999999999999999"

const seed = OutputReference { transaction_id, output_index: 0 }

const pool_ref = OutputReference { transaction_id, output_index: 1 }

const pending_ref =
  OutputReference { transaction_id: approval_transaction_id, output_index: 1 }

const next_pool_ref =
  OutputReference { transaction_id: approval_transaction_id, output_index: 0 }

const charge = 3_000_000

const first = Window { start: 120_000, end: 240_000 }

const second = Window { start: 300_000, end: 420_000 }

const third = Window { start: 480_000, end: 600_000 }

fn windows() -> List<Window> {
  [first, second, third]
}

fn during(window: Window) -> Interval {
  Interval {
    lower_bound: interval.after(window.start).lower_bound,
    upper_bound: interval.entirely_before(window.end).upper_bound,
  }
}

fn editor_terms() -> Permit {
  Permit {
    merchant: editor,
    recipient: address.from_verification_key(editor)
      |> address.with_delegation_key(editor),
    policy: editor_policy,
    amount: charge,
    windows: windows(),
    next: 0,
    revoked: False,
  }
}

fn music_terms() -> Permit {
  Permit {
    ..editor_terms(),
    merchant: music,
    recipient: address.from_verification_key(music),
    policy: music_policy,
  }
}

fn pool() -> Pool {
  Pool { owner, floor, permits: [editor_terms(), music_terms()] }
}

fn payment(recipient: Address, amount: Int) -> Output {
  Output {
    address: recipient,
    value: assets.from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn owner_payment(amount: Int) -> Output {
  payment(
    address.from_verification_key(owner) |> address.with_delegation_key(owner),
    amount,
  )
}

fn pool_output(state: Pool, free: Int) -> Output {
  Output {
    ..payment(address.from_script(vault_hash), free + floor),
    value: assets.from_lovelace(free + floor)
      |> assets.add(vault_hash, "KadoVault", 1),
    datum: InlineDatum(state),
  }
}

fn pool_input(state: Pool, free: Int) -> Input {
  Input { output_reference: pool_ref, output: pool_output(state, free) }
}

fn quote(policy: ByteArray, index: Int, settings: SettingsDatum) -> Input {
  Input {
    output_reference: OutputReference { transaction_id, output_index: index },
    output: Output {
      ..payment(address.from_script(policy), 2_000_000),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, "KadoOffer", 1),
      datum: InlineDatum(settings),
    },
  }
}

fn price_settings() -> SettingsDatum {
  SettingsDatum { current: charge, next: None, next_apply: None }
}

fn opening() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input { output_reference: seed, output: owner_payment(8_000_000 + floor) },
    ],
    reference_inputs: [
      quote(editor_policy, 4, price_settings()),
      quote(music_policy, 5, price_settings()),
    ],
    outputs: [pool_output(pool(), 8_000_000)],
    mint: assets.from_asset(vault_hash, "KadoVault", 1),
    extra_signatories: [owner],
  }
}

fn open(tx: Transaction) -> Bool {
  shared_pool.shared_pool.mint(
    seed,
    owner,
    pending_hash,
    Open { out_ix: 0 },
    vault_hash,
    tx,
  )
}

test owner_opens_one_shared_pool_with_two_permissions_and_eight_free_ada() {
  open(opening())
}

test owner_can_open_a_pool_with_one_permission() {
  let state = Pool { ..pool(), permits: [editor_terms()] }
  open(
    Transaction {
      ..opening(),
      reference_inputs: [quote(editor_policy, 4, price_settings())],
      outputs: [pool_output(state, 8_000_000)],
    },
  )
}

test opening_requires_owner_signature() fail {
  expect open(Transaction { ..opening(), extra_signatories: [editor] })
  True
}

test opening_must_consume_unique_seed() fail {
  let unrelated = Input {
    output_reference: OutputReference { transaction_id, output_index: 9 },
    output: owner_payment(8_000_000 + floor),
  }
  expect open(Transaction { ..opening(), inputs: [unrelated] })
  True
}

test opening_rejects_more_than_one_state_token() fail {
  let duplicate = assets.from_asset(vault_hash, "KadoVault", 2)
  expect open(Transaction { ..opening(), mint: duplicate })
  True
}

test opening_rejects_duplicate_merchants() fail {
  let duplicate = Permit {
    ..music_terms(),
    merchant: editor,
    recipient: editor_terms().recipient,
  }
  let state = Pool { ..pool(), permits: [editor_terms(), duplicate] }
  expect
    open(Transaction { ..opening(), outputs: [pool_output(state, 8_000_000)] })
  True
}

test opening_rejects_overlapping_windows() fail {
  let overlapping = Window { start: 239_999, end: second.end }
  let permit = Permit { ..editor_terms(), windows: [first, overlapping, third] }
  let state = Pool { ..pool(), permits: [permit, music_terms()] }
  expect
    open(Transaction { ..opening(), outputs: [pool_output(state, 8_000_000)] })
  True
}

test opening_requires_each_merchants_current_offer() fail {
  expect
    open(
      Transaction {
        ..opening(),
        reference_inputs: [quote(editor_policy, 4, price_settings())],
      },
    )
  True
}

fn editor_used() -> Pool {
  Pool {
    ..pool(),
    permits: [Permit { ..editor_terms(), next: 1 }, music_terms()],
  }
}

fn editor_pending() -> Pending {
  Pending {
    owner,
    merchant: editor,
    recipient: editor_terms().recipient,
    source: pool_ref,
    permit_index: 0,
    period_index: 0,
    start: first.start,
    end: first.end,
    amount: charge,
  }
}

fn hold_output(pending: Pending) -> Output {
  Output {
    ..payment(address.from_script(pending_hash), pending.amount),
    datum: InlineDatum(pending),
  }
}

fn approving(free: Int) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [pool_input(pool(), free)],
    reference_inputs: [quote(editor_policy, 4, price_settings())],
    outputs: [
      pool_output(editor_used(), free - charge),
      hold_output(editor_pending()),
    ],
    validity_range: during(first),
    extra_signatories: [editor],
  }
}

fn approving_music(free: Int) -> Transaction {
  let state = Pool {
    ..pool(),
    permits: [
      Permit { ..editor_terms(), next: 1 },
      Permit { ..music_terms(), next: 1 },
    ],
  }
  let pending = Pending {
    ..editor_pending(),
    merchant: music,
    recipient: music_terms().recipient,
    source: next_pool_ref,
    permit_index: 1,
  }
  let input = Input {
    ..pool_input(editor_used(), free),
    output_reference: next_pool_ref,
  }
  Transaction {
    ..approving(free),
    inputs: [input],
    reference_inputs: [quote(music_policy, 5, price_settings())],
    outputs: [pool_output(state, free - charge), hold_output(pending)],
    extra_signatories: [music],
  }
}

fn spend(
  state: Pool,
  action: PoolAction,
  own: OutputReference,
  tx: Transaction,
) -> Bool {
  shared_pool.shared_pool.spend(
    seed,
    owner,
    pending_hash,
    Some(state),
    action,
    own,
    tx,
  )
}

fn approve(
  state: Pool,
  permit_index: Int,
  period_index: Int,
  tx: Transaction,
) -> Bool {
  spend(
    state,
    Authorize { permit_index, period_index, out_ix: 0, pending_ix: 1 },
    pool_ref,
    tx,
  )
}

fn approve_music(tx: Transaction) -> Bool {
  spend(
    editor_used(),
    Authorize { permit_index: 1, period_index: 0, out_ix: 0, pending_ix: 1 },
    next_pool_ref,
    tx,
  )
}

test two_merchants_can_authorize_successively_from_six_free_ada() {
  and {
    approve(pool(), 0, 0, approving(6_000_000)),
    approve_music(approving_music(3_000_000)),
  }
}

test one_of_two_merchants_can_authorize_with_five_free_ada() {
  approve(pool(), 0, 0, approving(5_000_000))
}

test second_merchant_cannot_spend_two_free_ada_or_use_the_floor() fail {
  expect approve_music(approving_music(2_000_000))
  True
}

test authorizing_requires_selected_merchant_signature() fail {
  expect
    approve(
      pool(),
      0,
      0,
      Transaction { ..approving(6_000_000), extra_signatories: [music] },
    )
  True
}

test already_used_period_cannot_be_authorized_again() fail {
  let tx = Transaction {
    ..approving(6_000_000),
    inputs: [pool_input(editor_used(), 6_000_000)],
  }
  expect approve(editor_used(), 0, 0, tx)
  True
}

test a_current_window_can_be_used_after_skipping_a_period() {
  let state = Pool {
    ..pool(),
    permits: [Permit { ..editor_terms(), next: 2 }, music_terms()],
  }
  let pending = Pending {
    ..editor_pending(),
    period_index: 1,
    start: second.start,
    end: second.end,
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(state, 3_000_000), hold_output(pending)],
    validity_range: during(second),
  }
  approve(pool(), 0, 1, tx)
}

test an_unused_earlier_period_cannot_be_authorized_in_a_later_window() fail {
  let tx = Transaction {
    ..approving(6_000_000),
    validity_range: during(second),
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test a_fourth_period_cannot_be_authorized() fail {
  let fourth = Window { start: 660_000, end: 780_000 }
  let state = Pool {
    ..pool(),
    permits: [Permit { ..editor_terms(), next: 4 }, music_terms()],
  }
  let pending = Pending {
    ..editor_pending(),
    period_index: 3,
    start: fourth.start,
    end: fourth.end,
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(state, 3_000_000), hold_output(pending)],
    validity_range: during(fourth),
  }
  expect approve(pool(), 0, 3, tx)
  True
}

test authorization_cannot_include_the_end_instant() fail {
  let tx = Transaction {
    ..approving(6_000_000),
    validity_range: interval.between(first.start, first.end),
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_rejects_empty_ranges() fail {
  let empty = Window { start: first.start, end: first.start }
  let tx = Transaction { ..approving(6_000_000), validity_range: during(empty) }
  expect approve(pool(), 0, 0, tx)
  True
}

test unchanged_active_price_allows_a_proposal_to_exist() {
  let next: Data = 4_000_000
  let pending_price = SettingsDatum {
    current: charge,
    next: Some(next),
    next_apply: Some(60_000),
  }
  let tx = Transaction {
    ..approving(6_000_000),
    reference_inputs: [quote(editor_policy, 4, pending_price)],
  }
  approve(pool(), 0, 0, tx)
}

test proposed_price_cannot_replace_a_mismatched_active_price() fail {
  let next: Data = charge
  let changed = SettingsDatum {
    current: 3_000_001,
    next: Some(next),
    next_apply: Some(60_000),
  }
  let tx = Transaction {
    ..approving(6_000_000),
    reference_inputs: [quote(editor_policy, 4, changed)],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test an_offer_reference_for_another_merchant_cannot_authorize() fail {
  let tx = Transaction {
    ..approving(6_000_000),
    reference_inputs: [quote(music_policy, 5, price_settings())],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorizing_one_permission_cannot_change_the_other_permission() fail {
  let state = Pool {
    ..pool(),
    permits: [
      Permit { ..editor_terms(), next: 1 },
      Permit { ..music_terms(), revoked: True },
    ],
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(state, 3_000_000), hold_output(editor_pending())],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_cannot_redirect_the_pending_payment() fail {
  let pending = Pending {
    ..editor_pending(),
    recipient: address.from_verification_key(editor),
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(editor_used(), 3_000_000), hold_output(pending)],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_cannot_extend_pending_expiry() fail {
  let pending = Pending { ..editor_pending(), end: first.end + 1 }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(editor_used(), 3_000_000), hold_output(pending)],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_cannot_underfund_the_pending_payment() fail {
  let pending = Output {
    ..hold_output(editor_pending()),
    value: assets.from_lovelace(2_999_999),
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(editor_used(), 3_000_000), pending],
    fee: 1,
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_cannot_include_another_asset_in_the_pending_payment() fail {
  let other_asset = "Unrelated"
  let wallet = payment(editor_terms().recipient, 2_000_000)
  let funding = Input {
    output_reference: OutputReference { transaction_id, output_index: 7 },
    output: Output {
      ..wallet,
      value: assets.add(wallet.value, music_policy, other_asset, 1),
    },
  }
  let hold = hold_output(editor_pending())
  let pending = Output {
    ..hold,
    value: assets.add(hold.value, music_policy, other_asset, 1),
  }
  let tx = approving(6_000_000)
  expect
    approve(
      pool(),
      0,
      0,
      Transaction {
        ..tx,
        inputs: [funding, ..tx.inputs],
        outputs: [pool_output(editor_used(), 3_000_000), pending, wallet],
      },
    )
  True
}

test pending_identity_must_use_the_consumed_pool_reference() fail {
  let pending = Pending { ..editor_pending(), source: seed }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [pool_output(editor_used(), 3_000_000), hold_output(pending)],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test a_pool_without_the_state_token_cannot_authorize() fail {
  let input = pool_input(pool(), 6_000_000)
  let output = Output {
    ..input.output,
    value: assets.from_lovelace(6_000_000 + floor),
  }
  let tx = Transaction {
    ..approving(6_000_000),
    inputs: [Input { ..input, output }],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

test authorization_cannot_send_the_state_token_to_the_merchant() fail {
  let continuation = Output {
    ..pool_output(editor_used(), 3_000_000),
    address: editor_terms().recipient,
  }
  let tx = Transaction {
    ..approving(6_000_000),
    outputs: [continuation, hold_output(editor_pending())],
  }
  expect approve(pool(), 0, 0, tx)
  True
}

fn withdrawing() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [pool_input(editor_used(), 5_000_000)],
    outputs: [pool_output(editor_used(), 3_000_000), owner_payment(2_000_000)],
    extra_signatories: [owner],
  }
}

fn withdraw(tx: Transaction) -> Bool {
  spend(
    editor_used(),
    Withdraw { amount: 2_000_000, out_ix: 0, pay_ix: 1 },
    pool_ref,
    tx,
  )
}

test owner_can_withdraw_free_balance_after_authorization() {
  withdraw(withdrawing())
}

test merchant_cannot_withdraw_owners_free_balance() fail {
  expect withdraw(Transaction { ..withdrawing(), extra_signatories: [editor] })
  True
}

test withdrawal_cannot_erase_an_already_used_period() fail {
  let tx = Transaction {
    ..withdrawing(),
    outputs: [pool_output(pool(), 3_000_000), owner_payment(2_000_000)],
  }
  expect withdraw(tx)
  True
}

fn editor_revoked() -> Pool {
  Pool {
    ..pool(),
    permits: [
      Permit { ..editor_terms(), next: 1, revoked: True },
      music_terms(),
    ],
  }
}

fn revoking() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [pool_input(editor_used(), 3_000_000)],
    outputs: [pool_output(editor_revoked(), 3_000_000)],
    extra_signatories: [owner],
  }
}

fn revoke(tx: Transaction) -> Bool {
  spend(editor_used(), Revoke { permit_index: 0, out_ix: 0 }, pool_ref, tx)
}

test owner_revokes_one_permission_with_no_offer_or_pending_input() {
  revoke(revoking())
}

test merchant_cannot_revoke_a_permission() fail {
  expect revoke(Transaction { ..revoking(), extra_signatories: [editor] })
  True
}

fn approving_next_window(before: Pool, editor_permission: Permit) -> Transaction {
  let after = Pool {
    ..before,
    permits: [Permit { ..editor_permission, next: 2 }, music_terms()],
  }
  let pending = Pending {
    ..editor_pending(),
    period_index: 1,
    start: second.start,
    end: second.end,
  }
  Transaction {
    ..approving(3_000_000),
    inputs: [pool_input(before, 3_000_000)],
    outputs: [pool_output(after, 0), hold_output(pending)],
    validity_range: during(second),
  }
}

test a_used_permission_can_authorize_its_next_window() {
  let active = Permit { ..editor_terms(), next: 1 }
  approve(editor_used(), 0, 1, approving_next_window(editor_used(), active))
}

test a_revoked_permission_cannot_authorize_in_an_otherwise_valid_future_window() fail {
  let revoked = Permit { ..editor_terms(), next: 1, revoked: True }
  expect
    approve(
      editor_revoked(),
      0,
      1,
      approving_next_window(editor_revoked(), revoked),
    )
  True
}

test other_merchant_can_authorize_after_editor_is_revoked() {
  let input = Input {
    ..pool_input(editor_revoked(), 3_000_000),
    output_reference: next_pool_ref,
  }
  let state = Pool {
    ..pool(),
    permits: [
      Permit { ..editor_terms(), next: 1, revoked: True },
      Permit { ..music_terms(), next: 1 },
    ],
  }
  let tx = approving_music(3_000_000)
  expect [_, pending] = tx.outputs
  spend(
    editor_revoked(),
    Authorize { permit_index: 1, period_index: 0, out_ix: 0, pending_ix: 1 },
    next_pool_ref,
    Transaction {
      ..tx,
      inputs: [input],
      outputs: [pool_output(state, 0), pending],
    },
  )
}

fn closing() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [pool_input(editor_revoked(), 3_000_000)],
    outputs: [owner_payment(3_000_000 + floor)],
    mint: assets.from_asset(vault_hash, "KadoVault", -1),
    extra_signatories: [owner],
  }
}

fn close(tx: Transaction) -> Bool {
  spend(editor_revoked(), Close { pay_ix: 0 }, pool_ref, tx)
}

test owner_closes_pool_and_recovers_the_floor_by_burning_the_state_token() {
  let tx = closing()
  and {
    close(tx),
    shared_pool.shared_pool.mint(
      seed,
      owner,
      pending_hash,
      Burn,
      vault_hash,
      tx,
    ),
  }
}

test closing_cannot_transfer_the_state_token_to_the_owner() fail {
  let wallet = owner_payment(2_000_000)
  let token_output = Output {
    ..wallet,
    value: assets.add(wallet.value, vault_hash, "KadoVault", 1),
  }
  let input = Input {
    output_reference: OutputReference { transaction_id, output_index: 8 },
    output: wallet,
  }
  let tx = closing()
  expect
    close(
      Transaction {
        ..tx,
        inputs: [input, ..tx.inputs],
        outputs: [owner_payment(3_000_000 + floor), token_output],
        mint: assets.zero,
      },
    )
  True
}

test closing_requires_the_full_balance_including_the_floor() fail {
  expect
    close(
      Transaction {
        ..closing(),
        outputs: [owner_payment(2_999_999 + floor)],
        fee: 1,
      },
    )
  True
}

fn capturing() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: pending_ref,
        output: hold_output(editor_pending()),
      },
    ],
    outputs: [payment(editor_terms().recipient, charge)],
    validity_range: during(first),
    extra_signatories: [editor],
  }
}

fn settle(action: HoldAction, tx: Transaction) -> Bool {
  shared_hold.shared_hold.spend(Some(editor_pending()), action, pending_ref, tx)
}

test merchant_captures_an_existing_hold_without_the_pool_or_offer() {
  settle(Capture { pay_ix: 0 }, capturing())
}

test owner_signature_cannot_replace_merchant_for_capture() fail {
  expect
    settle(
      Capture { pay_ix: 0 },
      Transaction { ..capturing(), extra_signatories: [owner] },
    )
  True
}

test capture_cannot_change_the_exact_beneficiary_address() fail {
  let payout = payment(address.from_verification_key(editor), charge)
  expect
    settle(
      Capture { pay_ix: 0 },
      Transaction { ..capturing(), outputs: [payout] },
    )
  True
}

test capture_cannot_deduct_fees_from_the_held_amount() fail {
  let payout = payment(editor_terms().recipient, 2_999_999)
  expect
    settle(
      Capture { pay_ix: 0 },
      Transaction { ..capturing(), outputs: [payout], fee: 1 },
    )
  True
}

test capture_cannot_start_at_expiry() fail {
  let tx = Transaction {
    ..capturing(),
    validity_range: during(Window { start: first.end, end: first.end + 1 }),
  }
  expect settle(Capture { pay_ix: 0 }, tx)
  True
}

test capture_rejects_a_range_crossing_expiry() fail {
  let tx = Transaction {
    ..capturing(),
    validity_range: during(Window { start: first.end - 1, end: first.end + 1 }),
  }
  expect settle(Capture { pay_ix: 0 }, tx)
  True
}

test two_holds_cannot_share_a_single_capture_output() fail {
  let second_hold = Pending { ..editor_pending(), source: next_pool_ref }
  let input = Input {
    output_reference: OutputReference { transaction_id, output_index: 9 },
    output: hold_output(second_hold),
  }
  let tx = capturing()
  let payout = payment(editor_terms().recipient, charge)
  expect
    settle(
      Capture { pay_ix: 0 },
      Transaction {
        ..tx,
        inputs: [input, ..tx.inputs],
        outputs: [payout, owner_payment(charge)],
      },
    )
  True
}

fn recovering() -> Transaction {
  Transaction {
    ..capturing(),
    outputs: [owner_payment(charge)],
    validity_range: interval.after(first.end),
    extra_signatories: [owner],
  }
}

test owner_recovers_expired_hold_at_the_exact_end_without_pool_or_offer() {
  settle(Reclaim { pay_ix: 0 }, recovering())
}

test owner_cannot_recover_one_instant_before_expiry() fail {
  let tx = Transaction {
    ..recovering(),
    validity_range: interval.after(first.end - 1),
  }
  expect settle(Reclaim { pay_ix: 0 }, tx)
  True
}

test recovery_requires_signature_from_the_owner() fail {
  let tx = Transaction { ..recovering(), extra_signatories: [editor] }
  expect settle(Reclaim { pay_ix: 0 }, tx)
  True
}

test recovery_requires_payment_to_the_owner_even_with_a_valid_signature() fail {
  let payout = payment(editor_terms().recipient, charge)
  let tx = Transaction { ..recovering(), outputs: [payout] }
  expect settle(Reclaim { pay_ix: 0 }, tx)
  True
}
