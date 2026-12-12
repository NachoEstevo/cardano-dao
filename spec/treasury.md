# A working treasury for a small DAO

Two teams need one integration maintained. They agree on fixed contributions,
a price for installations, a spending ceiling and a date to return the balance.
Each team signs its own deposit. Members review invoices for completed work.
A buyer can also pay the treasury directly. The group can fund several invoices
without handing its wallet to any individual.

This is a separate, fixed-term Preprod experiment. Use test ada only. A member
risks a share of the budget and network fees. Votes cannot guarantee delivery,
identity or independent judgement. Purchases are immediate and final. A buyer
gets no membership or automatic remedy if a service is never delivered. The
treasury can only account for sales paid to its contract. It issues no equity
or transferable voting tokens. Nobody promises income. Campaign and club
balances cannot be directed here by the organizer.

## Worked example

A contributes 25 tADA plus a separate 15 tADA state reserve. B contributes 75.
A buyer pays 20 for an installation. Both members approve a 10 tADA review.
B alone supports another 15 tADA invoice. B has 75% of the weight but only
one key. The reviewer receives 10 and the second invoice pays nothing.
At expiry any wallet can close. A gets 27.5 plus the reserve, B gets 82.5.
Without the sale, the same approved expense would leave them 22.5 and 67.5.
If B never joins, anyone can return A's 25 and the reserve at the funding
deadline. In every case the transaction sender pays the network fee separately.

## Encoding

The Plutus V3 validator `treasury` uses the same Settings policy and token
parameters as `campaign`, in that order. The token name is the BLAKE2b-256
hash of the serialized seed output reference. The validator hash is both
minting policy and payment script. The address has no stake credential.
All records use constructor 0. Amounts are integer lovelace, times are POSIX
milliseconds and each text field is a nonempty byte string. Preserve the
original bytes even when they are invalid UTF-8. Member and ballot encodings
match the existing campaign position and club ballot.

```aiken
type TreasuryTerms {
  name: ByteArray, purpose: ByteArray, members: List<Position>,
  unit_price: Int, offer: ByteArray, price: Int, max_invoice: Int,
  spend_limit: Int, funding_deadline: Int, vote_window: Int, closes_at: Int,
}

type Treasury {
  terms: TreasuryTerms, joined: List<VerificationKeyHash>,
  sales: Int, spent: Int, proposers: List<VerificationKeyHash>,
  pending: Option<Invoice>,
}

type Invoice {
  proposer: VerificationKeyHash, recipient: Address, title: ByteArray,
  evidence: ByteArray, amount: Int, vote_close: Int, ballots: List<Ballot>,
}

type Mint {
  Open { seed: OutputReference }
  Close
}

type Action {
  Join { member: VerificationKeyHash }
  Buy
  Propose { proposer: VerificationKeyHash, recipient: Address,
            title: ByteArray, evidence: ByteArray, amount: Int }
  Vote { voter: VerificationKeyHash, approve: Bool }
  Resolve
  Settle
}
```

`Some` is constructor 0 with one field and `None` is constructor 1 with
no fields. Action indices start at zero in declaration order.

## Invariants

- Only Open reads ContractsLibrary Settings. The authenticated current
  `rules.open` flag must be true. Campaign fees, quorum and position limits
  apply only to projects. The treasury rules below are immutable. A subsequent
  Settings change or loss of its operator cannot stop settlement.
- Two to eight key addresses, distinct by payment key. As in campaign payouts,
  allow no stake credential or an inline key or script hash. No pointers.
  Each member commits a positive whole number of units. At most one billion
  units in aggregate. Unit price is positive, each deposit is at least 4 tADA,
  and the target (units times unit price) is at most 100 million tADA.
- Name, purpose and offer are at most 64, 256 and 128 bytes respectively.
  Price is 2 to 100 million tADA inclusive. Total sales receipts may not exceed
  100 million tADA. The invoice ceiling is at least 2 tADA and at most a quarter
  of the target. The lifetime spending limit is at least the invoice ceiling
  and at most half of the target. Receipts cannot raise either limit.
- Open has a nonempty finite validity interval [start, end). End must precede
  the funding deadline. Vote window is 120,000 through 604,800,000 ms.
  The funding deadline plus the vote window plus 120,000 ms must fit by
  closes_at. The term ends within 365 days of start.
- Every state output is exactly one treasury token plus the founder reserve
  of 15 tADA plus joined deposits plus sales times price less spent. It must be
  output 0, with the exact inline datum and no reference script. Authenticate
  the same box on input. Other spending inputs must be payment key inputs.
  An opening consumes only key inputs including the seed. No other minting or
  burning on open, settlement or any intermediate action. Only the mandated
  output prefix is constrained. Fees and change are outside the treasury.
- Payouts are exact ADA-only outputs with no datum or reference script.
  Required signers are payment key hashes in the transaction body. A signature
  authorizes a deposit, but another key may supply inputs in the same transaction.

## Transitions

1. **Open.** Mint one token. The first member signs and deposits their share
   plus the reserve. Only their key is in joined. Sales and spent start at
   zero, proposers is empty and there is no pending invoice.
2. **Join.** Before or up to the funding deadline (exclusive upper bound
   at most the deadline), the named unjoined member signs, prepends their
   key to joined and deposits their exact share. The last join activates
   the treasury immediately. An incomplete treasury cannot sell or spend.
3. **Buy.** Once fully funded and until closes_at, any wallet may add one
   sale at the fixed price, including while an invoice is pending. Increment
   sales by one. The full price enters the treasury. No member signature.
4. **Propose.** After full funding, a member signs once per term to propose
   a single payment to a nonmember payment key. No invoice can be pending.
   Title and public evidence are each 1 to 128 bytes. Amount is at least
   2 tADA, within the per-invoice ceiling and the remaining lifetime limit.
   Require a finite interval [start, end) of 1 to 120,000 ms. The vote closes
   at end plus vote_window, at or before closes_at. Prepend the proposer to
   proposers. The pending invoice starts with zero votes.
5. **Vote.** A member signs before the pending vote closes (exclusive upper
   bound at most vote_close). Prepend the new ballot after removing that key's
   old one. No other member's vote changes. A proposer can vote separately.
6. **Resolve.** Anyone may resolve at or after vote_close, even after expiry.
   Count each member once. At least two keys must approve. Apply ContractsLibrary
   DAO proposal winner to [yes units, total units minus yes units]. Only a
   unique win for yes pays. Ties and abstentions cannot authorize a payment.
   If approved, increase spent by the invoice amount, check the treasury delta
   with the ContractsLibrary Smart Wallet lovelace spending limit predicate
   (strict bound of max_invoice plus one lovelace) and pay the specified
   recipient at output 1. Otherwise leave spent unchanged. Always clear the
   pending invoice and retain the proposer history. An unrelated extra payment
   from the sender does not count as treasury spending.
7. **Settle.** Anyone may burn the unique token after funding fails, starting
   at the funding deadline, or when fully funded at or after closes_at. Resolve
   any pending invoice first. Pay the reserve separately to the first member at
   output 0. Then pay joined members in original terms order, skipping missing
   members. Incomplete funding returns exact deposits. Otherwise divide the net
   pool excluding the reserve by units, round each share down to lovelace and
   give the last member the remainder. No further state output.

## Trust and liveness

This uses the open-source voting and spending predicates and a live Settings
instance. It does not deploy the complete ContractsLibrary DAO or Smart Wallet.
The limits protect the remaining balance even when a majority is aligned.
Multiple keys can belong to one person. A nonmember address can belong to a
member. A vote approves a payment, it cannot verify evidence or service quality.
Members cannot exit early. A pending invoice can delay the next proposal for a
vote window. Each member has only one proposal slot even if it fails.
Someone must submit resolution and settlement transactions and cover fees.
One state output serializes activity. Refresh and review again on contention.
Terms, keys, evidence and balances are public forever. Never put secrets here.
