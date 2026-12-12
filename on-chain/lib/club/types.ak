use aiken/crypto.{VerificationKeyHash}
use campaign/types.{Position}
use cardano/address.{Address}
use cardano/assets.{AssetName, Lovelace}
use cardano/transaction.{OutputReference}

pub type Club {
  terms: ClubTerms,
  sales: Int,
  ballots: List<Ballot>,
}

pub type ClubTerms {
  campaign_id: AssetName,
  developer: Address,
  members: List<Position>,
  offer: ByteArray,
  price: Lovelace,
  per_sale: Lovelace,
  proposal: ByteArray,
  beneficiary: Address,
  grant: Lovelace,
  sales_close: Int,
  vote_close: Int,
}

pub type Ballot {
  voter: VerificationKeyHash,
  approve: Bool,
}

pub type Mint {
  Open { seed: OutputReference }
  Close
}

pub type Action {
  Buy
  Vote { voter: VerificationKeyHash, approve: Bool }
  Settle
}
