# What can a 75% member spend alone?

[Follow the two invoices](https://rally-cardano-preprod.vercel.app/#/treasury/d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6) · [See the missing deposit](https://rally-cardano-preprod.vercel.app/#/treasury/91c2b8e40822ea0340118a79425d6479bacfecd636acec2d8a154bc1e945f638) · [Read the rules](../spec/treasury.md)

Two teams share the cost of maintaining a reporting tool. One pays a quarter of
the budget and the other pays the rest. Can the larger team use its three votes
to pay a reviewer on its own? **The second invoice paid zero.** Each payment
needed both a majority of all units and at least two approving payment keys.

On 12 December 2026 we ran both examples on Cardano Preprod. Our team
controlled five test keys. Ana and Bruno were members. Three other wallets
played buyer, reviewer and transaction sender. Nobody bought a real service.
These receipts demonstrate the accounting and voting rules. They cannot prove
independent ownership, quality of work or market demand.

## One sale and two invoices

The group agreed to a maximum of 15 tADA per invoice and 25 over the term.
A sale added money to the balance without raising either limit. The running
balance includes Ana's 15 tADA reserve. Senders paid network fees separately.

| Signed transaction | Effect in tADA | Balance | Network fee |
| --- | --- | ---: | ---: |
| [Ana opened](https://preprod.cardanoscan.io/transaction/e59517fcad74f036ff4e2b49eeda4abde9ef65fc02bcaf8ecf4df0a72debeb70) | 25 deposit and 15 reserve | 40 | 0.363746 |
| [Bruno joined](https://preprod.cardanoscan.io/transaction/0c8fc35e95128aba15ea9d82c120573a41e5bcdcabfb94e3c31632305a187724) | 75 deposit | 115 | 0.348194 |
| [Buyer ordered a setup](https://preprod.cardanoscan.io/transaction/5f75d127278224934f256ce99578070a5d8feafed57ab9a3a82828f85e43317e) | 20 to the group | 135 | 0.337244 |
| [Ana requested a review](https://preprod.cardanoscan.io/transaction/a03e116576ed7ce336a57c3dae76ae247061a6fe08b54ca1156146036097f182) | 10 requested | 135 | 0.372492 |
| [Bruno voted yes](https://preprod.cardanoscan.io/transaction/f8386dd9419a7b6b9b949289b5f4c11dc9dec8ead21422aabe47ad659ec0286d) | Three units, one key | 135 | 0.357681 |
| [Ana voted no](https://preprod.cardanoscan.io/transaction/789c632f7ea855f6e5d933bd3d8e535b4047d5958e47a63cdad6b43831858b7b) | Three in favor, one against | 135 | 0.360066 |
| [Ana changed to yes](https://preprod.cardanoscan.io/transaction/558ce622b3386f99fd0b9b7cafe51350f2c0440e98cd0e6cb1cfad26b47d9593) | Four units, two keys | 135 | 0.360100 |
| [Another wallet resolved](https://preprod.cardanoscan.io/transaction/4ea0bda57b7cd901a1e9f103beb857366b421a445a064e7128da159e0c91366c) | 10 to the reviewer | 125 | 0.353789 |
| [Bruno asked for another review](https://preprod.cardanoscan.io/transaction/c48c5b5ea5ce57a3c8b41992f8e34ca42da5594fa1b1a5779d086a6bd2fcc9ac) | 15 requested | 125 | 0.374019 |
| [Bruno voted yes](https://preprod.cardanoscan.io/transaction/ba5b06a46e73f4b03316b22c94c6ee933032dcfa8856dff99065f363f90ec582) | Three units, one key | 125 | 0.358798 |
| [Another wallet resolved](https://preprod.cardanoscan.io/transaction/3a3118af490394d63595d579e5806ebc7ee67c49d05b452355769732e0fc0626) | 0 paid | 125 | 0.344277 |
| [Another wallet settled](https://preprod.cardanoscan.io/transaction/0a35ef9781e28b95ab76d8512ab7ad3be8684050aa54d5042a3660f5a84d47aa) | 27.5 and 82.5 to members, 15 reserve to Ana | 0 | 0.326347 |

Ana first voted against the [review of the two clubs](https://github.com/NachoEstevo/cardano-dao/blob/d2a2321474fde6edd4692833d787335426747314/docs/club-preprod.md).
Her final vote replaced her earlier vote. The [second request](https://github.com/NachoEstevo/cardano-dao/blob/d2a2321474fde6edd4692833d787335426747314/spec/club.md)
had one supporter at the deadline. The same outside key submitted both
resolutions and the final settlement. It could neither choose a recipient
nor change the amount. A transaction still requires a sender to act and pay.

The two members put in 100. The buyer added 20 and the reviewer received
10. The remaining 110 went back to the two members in a 1 to 3 split. With
no sale the same expense would have left 90. The 12 network fees totaled
4.256753 tADA. The reserve was returned separately at closing.

## What if the other member never shows up?

In a separate round [Ana deposited 25 plus 15 in reserve](https://preprod.cardanoscan.io/transaction/c23d876f3e0ead5c545239e19d93af726c25c8f21a0a6772ce85afab12bb3ea1).
Bruno never joined. At the funding deadline [a nonmember returned both outputs to Ana](https://preprod.cardanoscan.io/transaction/7f1156b6bd3c5ee9db31ac27a95a2850ff3a4f721a5397af9f9da1c9183ccd5d).
That wallet paid 0.325820 tADA for settlement. Ana paid 0.365946 to open.
No invoice or purchase was possible. Both rounds ended with a burned state
token and zero remaining in their state outputs.

## Check the five wallets

We reconciled unspent outputs before and after both rounds, excluding the
separate publication of the script. In tADA, positive numbers mean a gain
to that wallet across the two test rounds.

| Test role | Cash flow before network fees | Fees paid | Net change |
| --- | ---: | ---: | ---: |
| Ana | +2.500000 | 1.822350 | +0.677650 |
| Bruno | +7.500000 | 1.438692 | +6.061308 |
| Buyer | -20.000000 | 0.337244 | -20.337244 |
| Reviewer | +10.000000 | 0 | +10.000000 |
| Outside sender | 0 | 1.350233 | -1.350233 |
| **Total** | **0** | **4.948519** | **-4.948519** |

The [reference script](https://preprod.cardanoscan.io/transaction/8c03d5a1ad617f4d14ff7ed816db6114a32ba1d71a2cd598e4e54414cae0cf7a) sits in output 0 with
33.333540 tADA. Publication cost 0.498537 tADA in network fees. That output
has no state token and cannot be recovered by this contract. It is a one-time
test deployment cost, separate from every group's refundable reserve.

## Reproduce the checks

Open either link above without a wallet. Inspect the addresses, votes,
payment and burn. Download the ledger and sum the `in_lovelace` and
`out_lovelace` columns. They match at 135,000,000 for the funded round and
40,000,000 for the missed round. The request and network fee columns are
separate. The receipt reader checks the signed transaction bodies, required
keys, linked outputs, votes, payments and burn. Check block inclusion with
an independent explorer or your own node.

After `just build`, run these from the repository root.

```sh
cd frontend
npm test -- src/chain/treasuries.test.tsx
cd ../off-chain
npm exec -- tsx scripts/archive-treasury.mts d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6
npm exec -- tsx scripts/archive-treasury.mts 91c2b8e40822ea0340118a79425d6479bacfecd636acec2d8a154bc1e945f638
```

The tests replay the public receipts with the provider disabled. The last
two commands use the Preprod index and write verified archives to
`frontend/src/chain/treasury-receipts/`. Review changes before committing.
The browser replay covers up to 128 state spends per treasury. Past that
limit, use a chain index to review the full history. Missing old history
does not prevent the on-chain settlement of a valid live output.
