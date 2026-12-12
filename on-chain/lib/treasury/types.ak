use aiken/crypto.{VerificationKeyHash}
use campaign/types.{Position} as campaign_types
use cardano/address.{Address}
use cardano/assets.{Lovelace}
use cardano/transaction.{OutputReference}
use club/types.{Ballot}

pub type TreasuryTerms {
  name: ByteArray,
  purpose: ByteArray,
  members: List<Position>,
  unit_price: Lovelace,
  offer: ByteArray,
  price: Lovelace,
  max_invoice: Lovelace,
  spend_limit: Lovelace,
  funding_deadline: Int,
  vote_window: Int,
  closes_at: Int,
}

pub type Treasury {
  terms: TreasuryTerms,
  joined: List<VerificationKeyHash>,
  sales: Int,
  spent: Lovelace,
  proposers: List<VerificationKeyHash>,
  pending: Option<Invoice>,
}

pub type Invoice {
  proposer: VerificationKeyHash,
  recipient: Address,
  title: ByteArray,
  evidence: ByteArray,
  amount: Lovelace,
  vote_close: Int,
  ballots: List<Ballot>,
}

pub type Mint {
  Open { seed: OutputReference }
  Close
}

pub type Action {
  Join { member: VerificationKeyHash }
  Buy
  Propose {
    proposer: VerificationKeyHash,
    recipient: Address,
    title: ByteArray,
    evidence: ByteArray,
    amount: Lovelace,
  }
  Vote { voter: VerificationKeyHash, approve: Bool }
  Resolve
  Settle
}
