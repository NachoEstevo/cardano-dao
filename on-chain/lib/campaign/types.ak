use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{Lovelace}
use cardano/transaction.{OutputReference}

pub type Campaign {
  terms: Terms,
  positions: List<Position>,
  evidence: List<ByteArray>,
}

pub type Terms {
  title: ByteArray,
  brief: ByteArray,
  developer: Address,
  sponsor: Address,
  reserve: Lovelace,
  approvers: List<VerificationKeyHash>,
  quorum: Int,
  goal: Int,
  minimum: Int,
  funding_deadline: Int,
  milestones: List<Milestone>,
  fee: Int,
  fee_to: Address,
}

pub type Milestone {
  unit_price: Lovelace,
  deadline: Int,
}

pub type Position {
  refund_to: Address,
  units: Int,
}

pub type Mint {
  Create { seed: OutputReference }
  Close
}

pub type Action {
  Contribute { refund_to: Address, units: Int }
  Pay { evidence: ByteArray }
  Refund
}

pub type ProtocolSettings {
  rules: Rules,
}

pub type Rules {
  open: Bool,
  min_quorum: Int,
  max_contributors: Int,
  fee: Int,
  fee_to: Address,
}
