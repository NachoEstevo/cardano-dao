use aiken/crypto.{VerificationKeyHash}
use campaign/types.{Position} as campaign_types
use cardano/address.{Address}
use cardano/assets.{Lovelace}
use cardano/transaction.{OutputReference}
use club/types.{Ballot}

pub type VentureTerms {
  title: ByteArray,
  brief: ByteArray,
  developer: Address,
  goal: Int,
  unit_price: Lovelace,
  minimum_yes: Int,
  quorum: Int,
  funding_deadline: Int,
  delivery_deadline: Int,
  vote_close: Int,
  offer: ByteArray,
  price: Lovelace,
  per_sale: Lovelace,
  sale_window: Int,
  fee: Int,
  fee_to: Address,
}

pub type Venture {
  terms: VentureTerms,
  positions: List<Position>,
  evidence: Option<ByteArray>,
  ballots: List<Ballot>,
  sales_close: Option<Int>,
  sales: Int,
}

pub type Mint {
  Open { seed: OutputReference }
  Close
}

pub type Action {
  Back { refund_to: Address, units: Int }
  Deliver { evidence: ByteArray }
  Vote { voter: VerificationKeyHash, approve: Bool }
  Resolve
  Buy { buyer: VerificationKeyHash }
  Settle
}
