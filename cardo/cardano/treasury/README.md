# Card funding policy

A personal release needs one signer. A company release needs two distinct
signers from a set of three. The [validator](validators/treasury.ak) checks
the signers with ContractsLibrary `is_authorized`, verifies the unique state
token, and limits both individual releases and the total in a funding period.
A release must preserve the reserve at output 0 and pay the approved amount
to the specified recipient at output 1. Its commitment binds the payment to
a funding instruction. A pause blocks releases until the signers lift it.

## Reproduce the boundary

From the repository root with Aiken 1.1.24, run

```sh
aiken check -D cardo/cardano/treasury
```

The [tests](validators/treasury.test.ak) start with 300 of a 1,000 tADA
allowance used. A payment of 700 fits. One lovelace more fails. Compare
`rollover_at_boundary` with `paused_company_stays_paused_at_rollover`.
A new period restores the allowance but cannot lift a pause. A resume in
the same period cannot reset the amount already spent.

This policy controls test ADA. It cannot verify a currency conversion,
issuer credit or merchant payment. Its local blueprint stays here. The
[member treasury](../../../spec/treasury.md) is a different contract.
The [public Preprod deployment](../../../README.md#cardo-on-preprod) includes the script address, policy ID and both receipts. Run [the verifier](verify-preprod.mjs) to check the opening and release without a wallet.
