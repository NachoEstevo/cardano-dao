# Requesting one purchased service on Preprod

A [Venture purchase](venture.md) records the buyer's payment key hash. The
project developer signs a private invitation. The buyer verifies that
signature before signing a request for one service. This exchange creates
no transaction, fee, new payment, membership, refund or voting right. Club
and treasury transactions are ineligible.

## What each side must trust

Each side obtains its **own** history through `readActiveVentureHistory` or
`readVentureReceipt` using the registered Preprod deployment and a trusted
Preprod chain source. Both readers verify the deployment and replay the
project. A settled project keeps its purchase events. A receipt copied from
someone else, a screenshot, a wallet balance or a transaction ID alone cannot
establish payment.

Only local code supplies `{ history, saleTxHash }` to the SDK. A
`VentureHistory` object does not carry proof of its origin. Never deserialize
one received from the other party. Only the signed invitation and response
strings cross the private channel. Keep the same trusted conversation
throughout. Signatures prove control of the keys. Someone could still relay
a genuine invitation and response.

## Exchange

1. The seller selects one unused sale and calls
   `createServiceChallenge(purchase, Date.now())`. Keep that exact string
   locally. Sign `sellerMessage(purchase, challenge, Date.now())` with the
   developer's payment key. Send only the code returned by
   `await createServiceInvitation(purchase, challenge, sellerSignature, Date.now())`.
   Replacing the stored challenge invalidates the previous response at the seller.
2. The buyer calls `await readServiceInvitation(purchase, code, Date.now())`
   before signing. This verifies the seller and returns the buyer's
   `challenge` and sale details. A bare `readServiceChallenge` checks only
   the terms and time. Never use it to authenticate the seller. Show the
   request and check the seller, price and sale. Sign the returned challenge
   using the exact buyer payment key. Send only `encodeServiceResponse(signature)`
   privately.
3. The seller calls
   `await verifyServiceResponse(purchase, localChallenge, response, Date.now())`.
   Use the still-current challenge the seller generated. A failed check throws.
   Success returns `{ buyer, seller, amount, expiresAt }`. After verification,
   atomically check that the stored challenge is unchanged, still valid and
   the sale unused. In the same operation consume the challenge and mark the
   **sale** used before delivery.

For each signer, use Mesh 2.0.1 `await wallet.signData(message, signerBech32)`.
The raw [CIP-30 bridge](https://github.com/cardano-foundation/CIPs/blob/master/CIP-0030/README.md#apisigndataaddr-address-payload-bytes-promisedatasignature)
takes the address first and the UTF-8 bytes as hex second. Decline any
transaction prompt. Stop if the wallet cannot show and sign the exact message.

The SDK stores nothing. A valid response can verify repeatedly until expiry.
Local tracking cannot prevent reuse across devices or after clearing storage.
Coordinate delivery through one authoritative record per network, policy,
project and sale. Keep signatures, conversations and delivery details out of
public links, chain metadata, logs and analytics. Each code reveals the
signer's address, potentially including its stake credential.

## Signed bytes

Each message is one ASCII line of at most 640 characters. The buyer signs
the following fields joined by ` | ` with no surrounding whitespace or newline.

```text
Rally v1 | Request one service only | Cardano Preprod | Paid <amount> lovelace | Project <id> | Sale <tx> | Seller <seller> | Buyer <buyer> | Policy <policy> | Expires <utc> | Nonce <nonce>
```

The seller signs the same fields with the purpose `Verify one buyer only`
in place of `Request one service only`. The purposes remain distinct even
when the same key holds both roles.

The price is the exact decimal integer in the Buy event and project terms.
The project token name, sale hash and Web Crypto nonce each occupy 32 bytes.
The payment hashes and registered Venture policy each occupy 28 bytes. All
hex is lowercase. Expiry is UTC ISO 8601 with milliseconds and a trailing
`Z`. Accept only during the ten minutes immediately preceding expiry. No
project title, offer, delivery instructions or free text enters the payload.

The invitation is `RallyAsk1.<expiryMs>.<nonce>.<COSE_Key hex>.<COSE_Sign1 hex>`,
at most 2,450 characters. Expiry is decimal POSIX milliseconds without leading
zeros. Both parties reconstruct the exact messages from the sale, nonce and
expiry. The response is `Rally1.<COSE_Key hex>.<COSE_Sign1 hex>`, at most
2,304 characters.

Each code carries up to 128 bytes of COSE key and 1,024 bytes of COSE signature.
This profile accepts definite-length [CIP-8](https://github.com/cardano-foundation/CIPs/blob/master/CIP-0008/README.md)
structures, an inline exact payload, `hashed=false`, an empty external AAD,
EdDSA and an Ed25519 OKP key. Key IDs may be absent or match. Mesh 2.0.1
also places the public key in the protected key ID alone. The protected
address must be a testnet base or enterprise address with the expected
role's payment key. Testnet addresses alone cannot distinguish Preprod from
Preview. Verify the public key's BLAKE2b-224 hash independently against the
expected signer, then verify Ed25519 over the original protected bytes and
payload in the COSE signature structure.
