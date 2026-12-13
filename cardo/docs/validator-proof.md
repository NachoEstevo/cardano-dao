# What the contracts prove

## Cardo funding

The [funding validator](../cardano/treasury/validators/treasury.ak) calls the authorization helper in ContractsLibrary v0.1.0. It links each release to one continuing state, the approved payment and a bounded period. A personal payment uses one signer. A business payment requires two different signers. These are transaction authorization rules. The trial uses disposable keys and a simulated issuer.

With Node 22.13 or later, Aiken 1.1.24, just and Docker running in Linux mode, run from the repository root.

```sh
just -f cardo/justfile proof-cards
```

Look for the Aiken treasury result, the personal release and loading receipts, a test balance of $11.01 and the company limit result. The emulator first spends 300 of 1,000 units. It evaluates 700, 701 and 900 against the same state. Only 700 fits. The executable scenario also checks a single signer, a paused account and recovery. The [test suite](../cardano/treasury/validators/treasury.test.ak) covers attempts to reset spend on resume and to bypass a pause on rollover.

For a local block producer and independent indexer use [Yaci](../cardano/yaci/README.md). The [observer](../cardano/treasury/yaci-proof.js) checks the opening, payment, deadline and recovery against the original order. The local chain is thrown away. A tADA self-payment with Lace proves control of the test wallet. A receipt from the simulated processor or IZIPAY sandbox is separate. Neither is evidence of a fiat conversion or live purchase.

**Public Preprod.** The [personal treasury](../../README.md#cardo-on-preprod) opened with 8 tADA in block 5,525,205 and released 2 tADA in block 5,525,208. The [verifier](../cardano/treasury/verify-preprod.mjs) derives the policy ID and address from the compiled validator, seed and rules. It checks the state token, script executions, recipient, amounts and updated allowance. This deployment uses one signer. Multi-party approvals are tested separately in the emulator.

## Read historical Preprod receipts

The team used a separate set of contracts for subscription reserves and shared spending before the event. The addresses and policy IDs in the [README](../../README.md#cardo-on-preprod) are historical evidence. This reader cannot create a transaction. It requires Node, Aiken, just and internet access. It does not require Docker, a wallet or a card account.

```sh
just -f cardo/justfile proof
```

The command builds the two earlier Aiken projects, then runs [the verifier](../cardano/evidence.js) with the pinned Lucid version. It reads Koios Preprod. Optionally provide `KOIOS_API_KEY` in an untracked `cardo/.env.local`. The verifier derives eight script addresses, checks four minting policy IDs and verifies 22 unique transactions against the [registry](../cardano/preprod-registry.json).

| Receipts | What to inspect |
| --- | --- |
| [7 reserve transactions](../cardano/contract/receipts.js) | Two initial reserves and the later committed version. The script verifies the hash, witnesses, test amounts, spending outpoints and script execution. |
| [5 subscription transactions](../cardano/lab/proof.json) | An offer is minted, two cycles are funded, a future cycle is canceled, the current one is collected and the offer is closed. |
| [10 shared-account transactions](../cardano/shared/proof.json) | The script checks two merchant offers, authorization, capture, withdrawal, revocation, closure and recovery. |

Each result depends on Koios inclusion data. The reader verifies signed transaction bodies against the public hashes. It does not independently synchronize Cardano. If a read fails, leave the result unverified. The local tests check the registry against compiled scripts and reject incomplete or duplicated provider responses. They cannot establish network inclusion.
