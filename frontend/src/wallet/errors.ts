export type WalletErrorKind =
  | "user-declined"
  | "account-changed"
  | "insufficient-balance"
  | "missing-collateral"
  | "collateral-warning"
  | "wrong-network"
  | "network-unverified"
  | "provider-unreachable"
  | "refund-not-due"
  | "expired-transaction"
  | "stale-utxo"
  | "wallet-missing"
  | "wallet-sync-pending"
  | "unknown";

export interface MappedError {
  readonly kind: WalletErrorKind;
  readonly title: string;
  readonly message: string;
  readonly action: string;
}

interface ErrorShape {
  readonly code?: unknown;
  readonly info?: unknown;
  readonly message?: unknown;
  readonly name?: unknown;
  readonly cause?: unknown;
  readonly status?: unknown;
}

function readErrorShape(error: unknown): ErrorShape {
  if (typeof error === "object" && error !== null) {
    return error as ErrorShape;
  }
  return {};
}

function collectErrorText(error: unknown, depth = 0): string {
  if (depth > 3 || error == null) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const causeText = "cause" in error ? collectErrorText(error.cause, depth + 1) : "";
    return `${error.name} ${error.message} ${causeText}`.trim();
  }
  if (typeof error === "object") {
    const shape = readErrorShape(error);
    const parts: string[] = [];
    if (typeof shape.name === "string") parts.push(shape.name);
    if (typeof shape.code === "string" || typeof shape.code === "number") {
      parts.push(String(shape.code));
    }
    if (typeof shape.info === "string") parts.push(shape.info);
    if (typeof shape.message === "string") parts.push(shape.message);
    if (shape.cause !== undefined) parts.push(collectErrorText(shape.cause, depth + 1));
    return parts.join(" ").trim();
  }
  return String(error);
}

function sanitizeBriefDetail(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

/**
 * Translate raw CIP-30 wallet, Mesh TxBuilder, and chain provider errors
 * into plain English messages without exposing internal URLs or keys.
 */
export function mapChainError(error: unknown): MappedError {
  const shape = readErrorShape(error);
  const codeStr = typeof shape.code === "string" ? shape.code.toUpperCase() : "";
  const codeNum = typeof shape.code === "number" ? shape.code : null;
  const text = collectErrorText(error);
  const lower = text.toLowerCase();

  if (codeStr === "REFUND_NOT_DUE_ON_CHAIN") {
    return {
      kind: "refund-not-due",
      title: "Waiting for the first eligible block",
      message: "The latest block the app can read is still before the refund deadline.",
      action: "Review the refund again after the next block.",
    };
  }
  if (codeStr === "WALLET_SYNC_PENDING") {
    return {
      kind: "wallet-sync-pending",
      title: "Wallet is still updating",
      message: "Your wallet still reports inputs that your last transaction spent on chain.",
      action: "Refresh the wallet balance and try again once it updates.",
    };
  }
  if (codeStr === "NETWORK_UNVERIFIED") {
    return {
      kind: "network-unverified",
      title: "Wallet network could not be verified",
      message: "The active provider did not confirm where your wallet funds are held.",
      action: "Refresh your wallet or choose another provider before signing.",
    };
  }

  // CIP-30 user declined (TxSignError.UserDeclined = 2, APIError.Refused = -3, DataSignError.UserDeclined = 3)
  if (
    codeNum === -3 ||
    (codeNum === 2 && /declin|cancel|reject|sign|user/i.test(lower)) ||
    /user declined|user rejected|user cancel|declined to sign|request was rejected|txsignerror.*2|refused by user/i.test(
      lower,
    )
  ) {
    return {
      kind: "user-declined",
      title: "Signature declined",
      message: "You cancelled the request in your Cardano wallet.",
      action: "Retry the action when you are ready to approve it in your wallet.",
    };
  }

  // CIP-30 APIError.AccountChange (-4)
  if (codeNum === -4 || /account.?chang|accountchange/i.test(lower)) {
    return {
      kind: "account-changed",
      title: "Wallet account changed",
      message: "Your Cardano wallet switched accounts or invalidated the current connection.",
      action: "Refresh or reconnect your wallet before signing any transaction.",
    };
  }

  // Wrong network (Mainnet vs Preprod / Preview)
  if (
    codeStr === "NETWORK_MISMATCH" ||
    /network.?mismatch|wrong network|mainnet.*preprod|preprod.*mainnet|different test network|expected network/i.test(
      lower,
    )
  ) {
    return {
      kind: "wrong-network",
      title: "Wrong Cardano network",
      message: "Your wallet is connected to a different Cardano network than this app expects.",
      action: "Switch your wallet extension to Cardano Preprod and reconnect.",
    };
  }

  // Specific collateral-return, collateral-balance, or collateral-drain warnings must NOT be
  // collapsed into "Collateral is not set".
  if (
    /collateral.?return|collateral.?remainder|collateral.?dust|collateral.?drain|total.?collateral|excess.?collateral|collateral.?balance|is_valid\s*=\s*false/i.test(
      lower,
    )
  ) {
    const detail = sanitizeBriefDetail(
      error instanceof Error ? error.message : typeof shape.message === "string" ? shape.message : text,
    );
    return {
      kind: "collateral-warning",
      title: "Collateral safety warning",
      message:
        detail ||
        "The transaction's collateral return or total collateral balance failed safety checks.",
      action:
        "Inspect the collateral input, return output, and is_valid flag before signing, or use an ADA-only collateral UTxO with enough room for return.",
    };
  }

  // Missing or unusable collateral
  if (
    codeStr === "INSUFFICIENT_COLLATERAL" ||
    codeStr === "INVALID_COLLATERAL" ||
    /no pure ada utxo|no collateral|missing collateral|collateral.*not set|set collateral|insufficient collateral|invalid collateral|collateral utxo/i.test(
      lower,
    )
  ) {
    return {
      kind: "missing-collateral",
      title: "Collateral is not set",
      message: "Your wallet does not have an ADA-only collateral UTxO available for script transactions.",
      action: "Set collateral (usually 5 tADA) in your wallet settings, then try again.",
    };
  }

  // Insufficient balance or below min-UTxO
  if (
    codeStr === "INSUFFICIENT_FUNDS" ||
    codeStr === "OUTPUT_BELOW_MIN_COIN" ||
    /insufficient.?funds|not enough ada|not enough lovelace|utxo balance insufficient|wallet has no ada|no utxos/i.test(
      lower,
    )
  ) {
    return {
      kind: "insufficient-balance",
      title: "Insufficient tADA balance",
      message: "Your wallet does not hold enough tADA to cover the amount, minimum UTxO deposit, and network fee.",
      action: "Request test ADA from the Cardano Preprod faucet and retry.",
    };
  }

  // Confirmation timeout: the tx was already submitted and may still land on chain.
  // Do NOT tell the user to immediately re-sign before checking the txid on chain.
  if (
    codeStr === "CONFIRM_TIMEOUT" ||
    /confirm(?:ation)?\s*time(?:d)?\s*out|timed out waiting for confirmation|tx.*confirmation.*timeout/i.test(
      lower,
    )
  ) {
    return {
      kind: "expired-transaction",
      title: "Confirmation timed out",
      message:
        "The transaction was submitted, but confirmation was not observed before the timeout. It may still land on chain.",
      action:
        "Check the transaction hash on a Preprod explorer and refresh chain state before rebuilding or signing again.",
    };
  }

  // Expired or outside validity window
  if (
    codeStr === "NOT_YET_VALID" ||
    codeStr === "EXPIRED" ||
    /outsidevalidityinterval|expired|validity interval|ttl|slot.*passed|transaction timed out/i.test(
      lower,
    )
  ) {
    return {
      kind: "expired-transaction",
      title: "Transaction window expired",
      message: "The transaction validity window closed before it was included on chain.",
      action:
        "Refresh chain state to verify whether an earlier transaction landed, then rebuild with the current slot.",
    };
  }

  // Stale or already-spent UTxO (concurrent campaign update)
  if (
    codeStr === "UTXO_NOT_FOUND" ||
    /badinputsutxo|unknown transaction input|input.*already spent|utxo.*not found/i.test(lower)
  ) {
    return {
      kind: "stale-utxo",
      title: "Chain state changed",
      message: "One of the UTxOs in this transaction was already spent by a newer transaction.",
      action: "Refresh the latest chain state and build the transaction again.",
    };
  }

  // Missing wallet extension
  if (/no cardano wallet|wallet.*not found|extension.*not installed/i.test(lower)) {
    return {
      kind: "wallet-missing",
      title: "Wallet extension not found",
      message: "No compatible CIP-30 Cardano wallet extension responded in this browser.",
      action: "Install a Cardano wallet (such as Eternl, Lace, or Yoroi) configured for Preprod and reload.",
    };
  }

  // Blockfrost / Demeter invalid key or quota error
  if (
    shape.status === 401 ||
    shape.status === 402 ||
    shape.status === 403 ||
    /http 401|http 402|http 403|invalid project token|invalid project_id|unauthorized auth token|project over usage limit/i.test(
      lower,
    )
  ) {
    return {
      kind: "provider-unreachable",
      title: "Chain provider key rejected",
      message: "The Cardano endpoint rejected the configured provider key or quota limit was reached.",
      action:
        "Verify your Blockfrost project_id (matching Preprod) or Demeter key, or clear the session key to fall back to public Koios.",
    };
  }

  // Provider unreachable / network failure / rate limit
  if (
    codeStr === "PROVIDER_FAILED" ||
    shape.status === 429 ||
    shape.status === 502 ||
    shape.status === 503 ||
    shape.status === 504 ||
    /failed to fetch|network error|econnrefused|enotfound|etimedout|http 429|http 50\d|cors|provider.*unreachable|rate limit|timed out/i.test(
      lower,
    )
  ) {
    return {
      kind: "provider-unreachable",
      title: "Chain provider unreachable",
      message: "The browser could not read from the configured Cardano endpoint.",
      action:
        "Check your network connection, verify your Blockfrost project_id or Demeter key if configured, or wait briefly for Koios rate limits to clear.",
    };
  }

  return {
    kind: "unknown",
    title: "Action could not be completed",
    message: "The wallet or chain provider returned an unexpected error.",
    action: "Check your wallet network and balance, then try again.",
  };
}
