# Backer projects on Preprod

A developer offers one deliverable. The people who fund it decide whether
it works. Only backers who say yes can pay for it. Those who pay share a
fixed portion of sales made through this contract until the offer ends.

Example. Five 25 tADA units fund a report tool. A, B and C take one, three
and one. The developer submits a release. A and B approve, C abstains. The
minimum is four units and two keys. Of 125 locked, 25 returns to C, 98 goes
to the developer and 2 goes to the protocol. A 100 tADA sale then sends 60
to the developer and adds 40 to the pool. At settlement A gets 10 and B 30.
C receives nothing from sales. If only B approves, everybody gets their
principal back and the developer receives zero. A yes can be changed before
the vote closes. Each transaction sender also pays a network fee.

## Boundary

This is a separate Plutus V3 state token, parameterized by the existing
ContractsLibrary Settings policy and asset name. It cannot move money from
campaigns, clubs or treasuries. The developer funds a separate 15 tADA reserve.
No token sale, equity, promised return, right to external sales, recurring
charge, custody or claim of independent identities. The developer might make
no sales here. A user who approves can lose the full amount approved. Buyers
pay immediately for one service and must arrange fulfilment separately.

## Wire format

Aiken constructor zero records use this field order. The SDK uses camelCase.
Times are integer POSIX milliseconds, amounts are integer lovelace. All
addresses retain the full payment and stake credentials. Only testnet key
addresses with supported stake credentials can receive position payments.
Fee destinations follow the campaign rules. All text lengths count bytes.
Preserve original bytes for signed data and reject deceptive text in the app.

- `VentureTerms(title, brief, developer, goal, unit_price, minimum_yes, quorum, funding_deadline, delivery_deadline, vote_close, offer, price, per_sale, sale_window, fee, fee_to)`.
  Title 1–64 bytes, brief 1–384, offer 1–128. Goal 2–7 whole units and no
  larger than the Settings contributor cap. A unit costs at least 2 tADA.
  Target at most 100 million tADA. Minimum yes units strictly above half of
  goal and at most goal. Quorum is the greater of two and Settings minQuorum,
  at most minimum_yes. Fee and fee_to match open Settings, with the campaign
  bounds of 0–500 basis points. The offer price is at most 100 million tADA.
  Each sale sets aside at least goal times 2 tADA for the pool and pays at
  least 2 tADA to the developer.
- Opening requires until < funding_deadline < delivery_deadline, vote_close at
  least 120,000 ms after delivery_deadline and at most 365 days after from.
  sale_window is 120,000 ms to 365 days. Use positive timestamps and cap the
  latest derived sales_close at JavaScript's safe integer maximum.
- `Venture(terms, positions, evidence, ballots, sales_close, sales)` uses campaign
  Position and club Ballot lists. Evidence is Option<ByteArray>, sales_close
  Option<Int>. Both None initially, empty lists and sales zero. Sales are a count.
- Mint constructors are Open(seed) and Close as in treasury. The spend
  constructors in order are Back(refund_to, units), Deliver(evidence),
  Vote(voter, approve), Resolve, Buy(buyer), Settle. Voter and buyer are
  payment key hashes. The buyer signer identifies who can request the service.
- Every spend and open has a finite interval [from, until), 0 < from < until,
  at most six hours wide. Deadlines bound until inclusively unless stated
  otherwise. A start condition bounds from inclusively. Work in slot times,
  rounding inward. The state token name commits to one consumed key seed.
  Open requires the developer signature. Only the expected mint or burn is
  allowed. Other consumed inputs use keys. State and payout outputs must match
  the prescribed ordered prefix exactly, including addresses, datum and value.
  No other script input may fund the operation. Return change after that prefix.
  A continuing state is always output zero with one token, an inline datum
  and the full balance. A closing operation burns the token.

## Transitions

1. **Back** through funding_deadline. Sign using the payment key of refund_to.
   Append the position. One position per key, distinct from the developer.
   Buy at least one and fewer than goal whole units without exceeding remaining
   units. Do not leave fewer possible participants than quorum. This means
   position count after backing plus units remaining must reach quorum.
   Before release the balance is reserve plus funded units times unit_price.
2. **Deliver** through delivery_deadline. Require full funding, no prior evidence,
   developer signature, and a 1–128 byte evidence reference. No other field changes.
3. **Vote** through vote_close, only after delivery. Require a funded key signature.
   Prepend the ballot, removing any older one from that voter. The last on-chain
   vote counts. No evidence replacement.
4. **Resolve** by anyone. Underfunded from funding_deadline, or funded without
   evidence from delivery_deadline, or delivered from vote_close. Without both
   minimum_yes units and quorum affirmative keys, burn and return the reserve
   to the developer at index 0 and every full deposit in position order.
   No fee. If both thresholds pass, spend only yes deposits. Preserve positions,
   evidence and ballots. The continuing state holds only the reserve with
   sales_close = until + sale_window and sales zero. At index 1 pay the developer
   the approved gross less the campaign fee. At index 2 pay the fee only if at
   least 2 tADA after flooring gross times fee divided by 10,000. Refund all no
   and absent voters in position order immediately after those outputs.
   A late resolution cannot compress the sales window.
5. **Buy** after successful resolution and through sales_close. The buyer must
   be the sole required signer in the body. Other input witnesses can cover a
   network fee without gaining a claim. Increment sales by one, limiting gross sales to 100
   million tADA. Pay price minus per_sale to the developer at index 1. The
   balance is reserve plus sales times per_sale. No member or voting right.
6. **Settle** from sales_close, by anyone. Burn. Return the reserve to the developer
   at index 0. Divide the sales pool among yes positions in original order,
   flooring pool times units divided by total yes units, with the last eligible
   position taking the remainder. Omit every share output when there were no sales.
   No payment or settlement happens until someone submits a transaction.

## Release checks

Verify the actual signed bytes, fees and script evaluation for seven positions,
all payouts and mixed decisions. Exercise threshold ties, missing evidence,
missing votes, a changed vote, funding shortfall, empty sales, sale rounding,
stale competing transactions, expired invitations and unrelated settlement
senders. Recheck existing policy hashes and historical receipts. Keep Mainnet
disabled pending independent review, appropriate legal review and operational
controls.
