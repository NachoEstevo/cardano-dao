# Shared Cardano transaction fees

The account reference script saved **302,982 lovelace** over five account spends after paying to create and recover the reference. The measured break-even was four spends. The host wallet needed **24.84715 ADA** temporarily to keep the reference output live.

## Measured fees

Run from `cardo/` after the locked Cardano install. These are emulator measurements for earlier experiments.

```powershell
aiken build cardano/lab
node --test cardano/shared/fees.test.mjs
```

The test ran five pairs on fresh Lucid Evolution 0.8.9 emulator ledgers, alternating inline and reference variants. Each pair used the same wallets, validity windows, permissions and amounts. It signed and submitted both paths to their respective ledgers, read confirmed outputs and measured fees from the signed transaction bodies. Signed CBOR lengths are in bytes. The emulator charged 44 lovelace per transaction byte and 15 per reference-script byte in the first tier. [Cardano transaction fee calculation](https://cardano-scaling.github.io/cardano-blueprint/ledger/transaction-fee.html)

| Operation | Inline fee | Reference fee | Saved (lovelace) | Signed bytes, inline → reference |
|---|---:|---:|---:|---:|
| Withdraw | 461,598 | 301,955 | 159,643 | 6,511 → 989 |
| Authorize merchant A | 487,603 | 328,491 | 159,112 | 6,734 → 1,207 |
| Revoke merchant A | 460,523 | 300,880 | 159,643 | 6,469 → 947 |
| Authorize merchant B | 487,846 | 328,735 | 159,111 | 6,734 → 1,207 |
| Close | 444,037 | 284,394 | 159,643 | 6,070 → 548 |
| Capture | 261,383 | 215,304 | 46,079 | 2,100 → 494 |
| Reclaim | 258,796 | 212,717 | 46,079 | 2,097 → 491 |

Each paired fee difference matched across all five runs. The added output moved the Plutus program from each spending transaction into a UTxO. Lucid removed the inline witness, and the spending transaction paid for the smaller body and the referenced bytes. The test verified this in the signed CBOR. [CIP-33](https://cips.cardano.org/cip/CIP-0033)

| Reference | Extra creation fee | Recovery fee | Recoverable deposit | Break-even |
|---|---:|---:|---:|---:|
| Account script, added to the opening transaction | 246,620 lovelace | 247,550 lovelace | 24.84715 ADA | 4 account spends |
| Pending-payment script, published separately | 238,541 lovelace | 188,810 lovelace | 7.96919 ADA | 10 captures or reclaims |

The account reference is specific to the account's script. Five account spends saved 797,152 lovelace before creation and recovery fees. The pending-payment reference is shared across accounts. Two hold spends saved 92,158 lovelace and left 335,193 lovelace of the setup and recovery cost uncovered. Deploying both references for the measured account alone would cost 32,211 lovelace more than inlining both scripts. Deposits represent ADA tied up while the outputs are live. Recovery returned each deposit less the measured fee.

## Use with the existing SDK

Append the account reference after the existing outputs when opening the account. The builder keeps its output indices and leaves signing and submission with the caller.

```js
import { addScriptReferenceOutput, recoverScriptReference, useScriptReference } from './cardano/shared/fees.js';
import { open, withdraw } from './cardano/shared/protocol.js';

const opening = addScriptReferenceOutput(
  open(lucid, protocol, openArgs), protocol.accountValidator, hostAddress
);
const unsignedOpening = await opening.complete();

// After signing and confirmation, obtain the live reference UTxO from the provider.
const unsignedWithdrawal = await useScriptReference(
  withdraw(lucid, protocol, withdrawalArgs), protocol.accountValidator, referenceUtxo
).complete();

// Select the reference host's wallet after the last use.
const unsignedRecovery = await recoverScriptReference(lucid, referenceUtxo).complete();
```

Use `useScriptReference` the same way with authorization, revocation and closing. Authorization keeps its existing Settings reference. Use `publishScriptReference(lucid, protocol.pendingValidator, hostAddress)` for a separate shared pending-payment deployment, then pass the live reference to capture or reclaim. If the host spends the reference, prepare a fresh transaction with the original inline builder. The published proof format still verifies the original inline flow.

## Contract checks

The pending-payment validator requires one script input per transaction. In the emulator, a capture containing both merchants' pending payments and both required signer keys was rejected before signing. A changed recipient was also rejected with the correct reference script. The SDK rejected missing and mismatched reference scripts. The benchmark exercised the unchanged validators in the emulator. Fee amounts, minimum deposits and reference availability on public networks still need to be measured with their live parameters.
