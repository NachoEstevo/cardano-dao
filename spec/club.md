# Backer clubs

A developer who has delivered a paid milestone can sell follow-on work through
a club. Each purchase pays the developer and adds a fixed amount to a shared
treasury. The funders vote on one named expense. Anyone can settle the round
after its deadline. The unused treasury goes to the original funders.

This is an optional Preprod experiment. The original [campaign](campaign.md)
works without it. A club has no spending power over a campaign, its reserve,
or anyone's wallet. It confers no equity, token, guaranteed return, claim on
outside revenue or right to direct the developer's business. A service buyer
pays immediately and must trust the seller to deliver. Use test ada only.

## One round

Two teams funded 25 and 75 of 100 units of a reporting tool. After the first
milestone payment, the developer opens a club for hosted installations. The
proposal would pay an independent reviewer 10 tADA to publish a compatibility
report. A customer buys an installation for 100 tADA. The developer gets 60
immediately. The club receives 40.

| Vote | Reviewer | Team A | Team B |
| --- | ---: | ---: | ---: |
| Both approve | 10 | 7.5 | 22.5 |
| Only the 75-unit team approves | 0 | 10 | 30 |
| Nobody votes | 0 | 10 | 30 |
| No sales | 0 | 0 | 0 |

The developer gets the separate 10 tADA reserve back on settlement. The
transaction sender pays network fees. There is no additional club fee. A
campaign refund or final payment can happen between opening and settlement.

## Data and identity

The Plutus V3 validator `club` takes one parameter, the **deployed campaign
policy ID**. Its minting and spending purposes have the same hash. Club IDs
are 32-byte token names from the same seed hashing scheme as campaigns. The
policy is different. A developer can open several rounds from a project.
Always show the exact club ID, terms and source campaign.

Every record below is constructor 0. Amounts are integer lovelace and deadlines
are POSIX milliseconds. Text limits count UTF-8 bytes. Chain readers must
tolerate arbitrary bytes and preserve them across transitions.

```aiken
type Club {
  terms: ClubTerms,
  sales: Int,
  ballots: List<Ballot>,
}

type ClubTerms {
  campaign_id: ByteArray,
  developer: Address,
  members: List<Position>,  // same order and encoding as Campaign
  offer: ByteArray,        // 1..128 bytes
  price: Int,
  per_sale: Int,           // treasury share
  proposal: ByteArray,     // 1..160 bytes
  beneficiary: Address,
  grant: Int,
  sales_close: Int,
  vote_close: Int,
}

type Ballot {
  voter: VerificationKeyHash,
  approve: Bool,
}

type Mint {
  Open { seed: OutputReference }
  Close
}

type Action {
  Buy
  Vote { voter: VerificationKeyHash, approve: Bool }
  Settle
}
```

## Opening

1. Consume the seed. Mint only one club token. Output 0 holds exactly that
   token and 10,000,000 lovelace at the stake-less club address, with an inline
   datum, zero sales, no ballots and no reference script. The developer signs.
2. Read an authentic campaign as a **reference input**. Check the exact
   campaign policy, address and token name, inline datum and one token. The
   campaign has sold its full goal and paid at least one milestone. Its next
   milestone has not expired. Copy the developer address and positions
   exactly. Membership then survives closure of the campaign. A campaign
   with only one milestone cannot open a club.
3. Require 2 to 8 positions with distinct payment keys, at most 1,000,000,000
   units in total. The developer, beneficiary and member keys must all be
   distinct. Addresses use the same key-address checks as campaign refunds.
   Distinct keys do not prove independent people.
4. The developer keeps at least half the price and at least 2,000,000. The
   price and grant each have an upper bound of 100,000,000,000,000. The grant
   is at least 2,000,000. Each member must be due at least 2,000,000 on a
   single sale even after the maximum expense, using
   `floor(floor(3 * per_sale / 4) * units / totalUnits)`. This rules out
   distributions too small to send. There is no dilution after opening.
5. Use a finite, nonempty validity interval [start, end). Its end is at or
   before the next milestone deadline and strictly before sales close.
   Voting ends at least 120 seconds after sales close, within 365 days of
   start. The short minimum supports Preprod rehearsals. Give real voters
   enough time to review the expense.

## Spending

Only the club input may be a script input. It must contain exactly its own
policy token and `10,000,000 + sales * per_sale` lovelace. A continuing
output always occupies index 0 at the same address with the same token,
immutable terms, exact balance, inline datum and no reference script. Minting
is empty on continuations. Payouts are exact, separate ADA-only outputs at
the complete listed addresses without datums or reference scripts. Payer
change follows the required outputs. Never send money directly to a script
address. Only the token-bearing output is spendable.

- **Buy.** The upper bound is at or before sales close. Increase sales by one
  and add exactly `per_sale` to the treasury. Pay `price - per_sale` to the
  developer at output 1. A transaction hash identifies a purchase. There is
  no customer data field or promise of automatic service delivery.
- **Vote.** Start at or after sales close and end at or before vote close.
  Require the grant to fit within a quarter of the treasury. The named
  member signs. Prepend the new ballot after removing that member's previous
  ballot. No other ballot or amount changes. A later confirmed ballot
  supersedes an earlier one. Votes are public.
- **Settle.** Start at or after vote close. Anyone can submit. Burn only the
  club token and pay the developer the reserve at output 0. Pay the grant
  at output 1 only if the treasury covers at least four times the grant,
  at least two distinct members approve and approving units are strictly
  more than half of all units. Otherwise the entire treasury is distributable.
  If there were sales, pay each original member in order, starting immediately
  after the required outputs. Each gets the floor of their proportional
  share. The last member also gets the remaining rounding dust (at most seven
  lovelace). With no sales, return only the reserve.

A missed vote, a tie, too few approvals or an unaffordable grant leaves the
money with funders. The developer cannot cancel a sale, amend a proposal,
redirect a distribution or stop settlement. Someone still needs to pay the
settlement fee. A colluding majority can approve a poor expense up to the
cap. The validator never checks real-world delivery, payment motives, or
revenue received elsewhere. An individual can control several keys.
