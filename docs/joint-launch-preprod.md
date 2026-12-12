# Did the developer agree to the job?

[Open the closed campaign](https://rally-cardano-preprod.vercel.app/#/campaign/e714c41bd7c33788d66633c3ba082d0c3f929aafee0cb85728f19dbdede1981d) and expand **Opening transaction and keys**.
Four payment keys signed the same terms before funding opened. Find the
[delivery](https://github.com/NachoEstevo/cardano-dao/blob/92708afe519c47bc5a60842bd2b821b9682cd531/docs/treasury-preprod.md) and the later payment on the same page.
The two approval keys signed that payment separately. The sponsor could
neither move their money nor substitute the developer after opening.

## What the five wallets did

We controlled all five Preprod test wallets on 12 December 2026. Two acted
as buyers commissioning one report. The others played developer, sponsor
and payment sender. This run used Mesh software wallets. We checked the
public view in a browser without an extension. The transactions show key
control, not five independent people or commercial demand.

| Preprod transaction | Required authorization | Effect in tADA | Network fee |
| --- | --- | --- | ---: |
| [Opening](https://preprod.cardanoscan.io/transaction/99eacd722e98bc55125fd82eb9a91c7dddd2aae5ff7da13083dfb16f68c8d810) | Sponsor, developer, A and B | Sponsor locks 4.5514 as reserve | 0.368783 |
| [A backs one unit](https://preprod.cardanoscan.io/transaction/4e03f587fcd05020d6d26fff24f1647868e39cb32a7b10c884d637cb387cb908) | A | 25 moves into the campaign | 0.327776 |
| [B backs three units](https://preprod.cardanoscan.io/transaction/b5b85fb8d41ac08743f8b8d5059c8593691b0b9ba45ad1522386880b48d54019) | B | 75 moves in, bringing the balance to 104.5514 | 0.331485 |
| [Payment and closure](https://preprod.cardanoscan.io/transaction/f4f41d65d3c5f75ec0a5d58b238eed35ce0b523a6a50b17b9192aeec9f7bcd72) | A and B approve, a fifth key pays the network | 98 to developer, 2 to protocol, 4.5514 back to sponsor | 0.318147 |

Network fees sum to 1.346191 tADA. The four opening signatures applied only
to the mint. We tried the submission check on an incomplete copy with a
test sender and verified that it stopped before contacting a submit endpoint.
The completed mint was 1,834 bytes. The 1,142-byte payment required both
backers again. We verified the report against the pinned Git bytes and
replayed both referenced treasuries before signing the payment.

A transient connection reset interrupted a final read before broadcast.
We checked that the original payment had not been sent, fixed the test
transport and repeated the review. The confirmed payment burned one token.
We checked the full output addresses, amounts and change in five balances.
The fifth key authorized its own network cost and had no approval vote.

## What to check before backing

The sponsor selects the reviewers. A launch signature proves a specific key
accepted exact terms. It says nothing about whether reviewers work for one
another. Even with every launch signature present, named approvers can still
vote for poor work. These buyers made their own keys mandatory by agreeing
to a two-of-two quorum. Contributions alone never change campaign voting
rights. A buyer who requires a veto should check the actual payment quorum.

A joint invitation is an ordinary V1 creation transaction with extra required
signers. Existing projects and the validator are unchanged. Anyone can create
another campaign with a similar title. Match the campaign ID, recipients,
reviewers, budget and evidence conditions. In an [earlier campaign](https://rally-cardano-preprod.vercel.app/#/campaign/f9f59ebed5179dac9b8c2f11e12571804410f58d4ff0907212ad8ceafaede99c)
only the sponsor had to sign the opening. The historical view now shows that
difference. A fee witness alone does not count as acceptance.
