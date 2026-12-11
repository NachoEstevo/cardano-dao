# Campaign

Several people pay for one piece of work together. Their money waits in a
campaign on chain. Approvers, named before anyone pays, release it to the
developer one milestone at a time. When a milestone is not paid by its deadline,
anyone can send every contributor the money that was not spent.

**Status.** Implemented by the [campaign validator](../on-chain/validators/campaign.ak).

## Actors

| Actor | Does | Signs |
|---|---|---|
| Sponsor | Creates the campaign, sets its terms and lends the reserve. | The creation |
| Contributor | Buys units before the funding deadline. | Their own contributions |
| Approver | Checks a delivery and agrees to pay for it. Can also agree to return the money early. | Payments and early refunds |
| Developer | Delivers the work and receives the payments. | Nothing |
| Anyone | Sends a refund that is due and pays its network fee. | Only the inputs that pay the fee |

One person can hold several roles. The exception is that the developer cannot
be an approver.

Nobody can change the terms, send the money anywhere else or stop a refund that
is due. That includes the sponsor, the owner of Settings and the authors of this
code.

## Worked example

A campaign sells 100 units at 10 ada. The first milestone pays 3 ada per unit
and the second pays 7. Ana buys 25 units and Bruno buys 75. The protocol fee is
2%, and it comes out of the payments to the developer.

| What happened | Developer | Protocol | Ana gets back | Bruno gets back |
|---|---:|---:|---:|---:|
| Funding closed at 99 units, 74 of them Bruno's | 0 | 0 | 250 | 740 |
| All units sold, first milestone never paid | 0 | 0 | 250 | 750 |
| First milestone paid, second never paid | 294 | 6 | 175 | 525 |
| Both milestones paid | 980 | 20 | 0 | 0 |

Amounts are in ada. The reserve and the network fees are separate. The reserve
returns to the sponsor when the campaign closes.

## On-chain pieces

**Script.** `campaign` is one script with two purposes. It is the minting policy
of the campaign tokens and it guards the campaign address. Both share one hash,
so a token of this policy at this address can only come from a valid creation.
The address has no stake credential. The script refuses every other purpose.

Its parameters are `settings_policy: PolicyId` and `settings_token: AssetName`.
They name one Settings instance from
[ContractsLibrary](https://github.com/input-output-hk/contracts-library).

**Token.** Each campaign has one token. Its name is `blake2b_256` of the
`OutputReference` of the seed, serialised as Plutus data. The seed is an output
that the creation spends. An output is spent once, so a name is minted once.

**Campaign output.** A live campaign is one output at the campaign address. It
holds the token, the reserve and the contributors' money. An output at that
address without a token is not a campaign, and nobody can ever spend it. A copy of
the script is published there, where it cannot be removed, so that transactions
can refer to it instead of carrying it.

### Datum

Every record is constructor 0, with its fields in this order. Times are POSIX
milliseconds. `title`, `brief` and `evidence` are text in UTF-8. The contract does
not check the encoding, so a reader has to accept any bytes.

```aiken
type Campaign {
  terms: Terms,
  // One entry per contributor, in order of arrival.
  positions: List<Position>,
  // What was delivered for each paid milestone, oldest first.
  evidence: List<ByteArray>,
}

type Terms {
  title: ByteArray,
  // What will be delivered, and how the approvers will check it.
  brief: ByteArray,
  developer: Address,
  sponsor: Address,
  // Ada that keeps the campaign output above the minimum of the ledger.
  reserve: Lovelace,
  approvers: List<VerificationKeyHash>,
  // How many approvers must sign.
  quorum: Int,
  // Units for sale.
  goal: Int,
  // Fewest units in one contribution.
  minimum: Int,
  funding_deadline: Int,
  milestones: List<Milestone>,
  // Hundredths of a percent of each payment that go to the protocol.
  fee: Int,
  fee_to: Address,
}

type Milestone {
  // What each unit pays for this milestone.
  unit_price: Lovelace,
  deadline: Int,
}

type Position {
  refund_to: Address,
  units: Int,
}
```

### Redeemers

Constructors are numbered in this order.

```aiken
// Minting
type Mint {
  Create { seed: OutputReference }
  Close
}

// Spending
type Action {
  Contribute { refund_to: Address, units: Int }
  // What was delivered and where.
  Pay { evidence: ByteArray }
  Refund
}
```

### Settings

The protocol keeps the rules for new campaigns in a ContractsLibrary Settings
instance. Its value is `ProtocolSettings { rules: Rules }`.

```aiken
type Rules {
  // New campaigns can be created.
  open: Bool,
  // Smallest quorum a new campaign can have.
  min_quorum: Int,
  // Most contributors a new campaign can have.
  max_contributors: Int,
  // The fee of new campaigns and who collects it.
  fee: Int,
  fee_to: Address,
}
```

Only the creation reads Settings. It uses the current value and ignores a pending
proposal. Changing or closing Settings never affects a campaign that exists, so
nobody can raise the fee of a campaign after people paid into it.

## Rules

These terms have one meaning below. The first three describe the campaign that a
transaction spends:

- **Sold** is the sum of the units of all positions. **Left** is the goal minus
  sold.
- **Paid** is the number of entries in `evidence`. The **next milestone** is the
  one at that index.
- **Price** is the sum of `unit_price` over all milestones. **Rate** is the same
  sum over the milestones that are not paid yet.
- A transaction **ends by** a time when its validity range has an end and the end
  is not later. It **starts from** a time when its range has a start and the start
  is not earlier. A range includes its start and excludes its end, so two windows
  that meet at a deadline never overlap.
- A **payout** is an output to an exact address, stake credential included. It
  holds only ada and has no datum and no reference script.
- A **key address** has a 28-byte key hash as its payment credential, and either
  no stake credential or a 28-byte key or script hash. Pointers are not key
  addresses.
- The **fee** of a payment is the payment times `fee` divided by 10,000, rounded
  down. A fee under 2 ada is zero, because the ledger rejects very small outputs.
- The approvers **agree** when at least `quorum` of them sign the transaction.
- The campaign **continues** when output 0 is at the campaign address with the
  same token, exactly the lovelace stated, no other asset and no reference script,
  its inline datum is the old one with only the change stated, and the transaction
  mints and burns nothing.
- The campaign **closes** when the transaction burns its token, mints and burns
  nothing else, and output 0 is a payout of at least the reserve to the sponsor.

### Create

1. The seed is spent. One token with its name is minted, and nothing else.
2. Output 0 is at the campaign address. It holds that token and exactly `reserve`
   lovelace, with no other asset and no reference script. Its inline datum has no
   positions and no evidence.
3. The sponsor's key signs, so nobody can open a campaign in somebody else's name.
4. A reference input holds the Settings token. Settings is open.
5. The terms are valid:

| Field | Valid when |
|---|---|
| `title` | It has 1 to 64 bytes. |
| `brief` | It has 1 to 1,000 bytes. |
| `developer`, `sponsor` | Each is a key address. |
| `approvers` | There are 1 to 5 distinct 28-byte hashes, and the developer's payment key is not among them. |
| `quorum` | It is at least 1 and at least `min_quorum`, and at most the number of approvers. |
| `minimum` | It is at least 1 and at most `goal`. |
| `goal` | It is at most `minimum` times the number of contributors allowed, which is `max_contributors` or 50, whichever is lower. |
| `milestones` | There are 1 to 4, each with a `unit_price` of at least 2 ada. |
| Deadlines | The transaction's validity range has a start and an end. The end, the funding deadline and the milestone deadlines strictly increase. The last deadline is at most 365 days after the start. |
| `fee`, `fee_to` | They are the ones in Settings. `fee` is from 0 to 500. `fee_to` is a key address, or the same with a script hash as its payment credential. |

The ledger requires more ada as the campaign datum grows, so the app picks a
reserve that covers the longest allowed evidence at every milestone. A smaller
reserve may require shorter evidence for a payment and still lets anyone send a
due refund, which uses ada-only payouts without datums.

The contract checks the addresses because an output to an address that the ledger
rejects could never be made, and the money that depends on it would be stuck. It
limits the deadlines so that nobody waits more than a year for a refund.

Because every payout carries no datum, `fee_to` must only use a script payment
credential whose Plutus V3 validator allows spending UTxOs without a datum.
Pointing `fee_to` to a Plutus V1/V2 script or a datum-requiring treasury script
will make protocol fees permanently unspendable.

### Close

6. With the `Close` redeemer, the transaction burns one token of this policy, and
   mints and burns nothing else. A token is always inside a campaign, so the rules
   for spending that campaign apply too.

### Every transaction that spends a campaign

7. The spent output is at the campaign address and holds exactly one campaign
   token.
8. Every other input belongs to a key. A transaction therefore spends one
   campaign, and two campaigns can never share a payout.

### Contribute

9. The transaction ends by the funding deadline.
10. `refund_to` is a key address, and its key signs.
11. `units` is positive and at most what is left. It is at least `minimum`, unless
    it takes everything that is left.
12. An address that already has a position adds to it. Any other address gets a new
    position at the end.
13. The campaign continues with the new positions and `units` times price more.

Rule 11 also limits how many contributors there can be, because `goal` limits how
many minimums fit. Taking every place means buying the whole goal, so nobody can
block a campaign with many tiny contributions.

### Pay

14. Nothing is left.
15. The transaction ends by the deadline of the next milestone.
16. The approvers agree.
17. The redeemer's `evidence` has 1 to 128 bytes and is not in the datum yet.
18. The payment is the goal times the next milestone's `unit_price`. Output 1 is a
    payout of exactly the payment less its fee to the developer. If the fee is not
    zero, output 2 is a payout of exactly the fee to `fee_to`.
19. After the last milestone, the campaign closes. Otherwise it continues with the
    payment less and the new `evidence` added at the end.

### Refund

20. The refund is due, or the approvers agree. While something is left, it is due
    when the transaction starts from the funding deadline. Once nothing is left, it
    is due when the transaction starts from the deadline of the next milestone.
21. Outputs 1 to n are payouts to the n positions, in order. Each pays at least
    the position's units times rate to its `refund_to`.
22. The campaign closes.

One transaction refunds everyone, so nobody is left behind. It also closes a
campaign that nobody funded, since that has no positions to pay.

## Transactions

| | Create | Contribute | Pay | Refund |
|---|---|---|---|---|
| Spends | Seed | Campaign | Campaign | Campaign |
| Reads | Settings | | | |
| Mints | +1 token | | −1 token if last | −1 token |
| Output 0 | Campaign | Campaign | Campaign, or reserve if last | Reserve |
| Output 1 | | | Payment | First position |
| Output 2 | | | Fee, if any | Second position |
| Outputs 3 to n | | | | Other positions |
| Signed by | Sponsor | Contributor | Approvers | Approvers if early |

Every transaction also has the inputs and the change of whoever pays its fee.
Change goes after the outputs in the table.

## Invariants

1. **Backed.** A campaign output holds exactly its reserve, sold times rate, and
   its token.
2. **Fixed terms.** The terms never change. Until the campaign closes, positions
   only grow.
3. **Three exits.** Lovelace leaves only as a payment to the developer and the
   protocol, a refund to the contributor who paid, or the reserve to the sponsor.
4. **No owner.** Nothing that happens after the creation reads Settings or needs a
   signature from the sponsor or from us.
5. **Equal refunds.** Every unit gets back the same amount, in the same
   transaction.
6. **Always a way out.** Once a refund is due, anyone can send it and no key can
   block it. The largest campaign that can be created fits in one transaction.
7. **One token, one campaign.** A token of this policy exists only inside a live
   campaign.

## What the contract cannot do

- Assess the work. Enough approvers can pay for a bad delivery, or pay every
  milestone on the same day.
- Know people. Several approver keys can belong to one person, and a key can be
  listed without its owner's consent.
- Return money before a deadline unless the approvers agree, or to a contributor
  who lost the key of their refund address.
- Act alone. Someone has to send the refund.
- Outlast every change to Cardano. If the network lowered its limits a lot, the
  largest campaigns might not fit in one transaction.
- Serve two people at once. Transactions on the same campaign compete for its
  output, and the one that arrives second has to be built again.
