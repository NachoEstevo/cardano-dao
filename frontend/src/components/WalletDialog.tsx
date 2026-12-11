import { useState } from "react";

import { formatAda, shortenAddress, shortenHash } from "../chain/format";
import { Button, Dialog, Notice } from "../ui";
import type { UseWalletResult } from "../wallet/useWallet";

export interface WalletDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly wallet: UseWalletResult;
  readonly expectedNetwork: string;
}

export function WalletDialog({ open, onClose, wallet, expectedNetwork }: WalletDialogProps) {
  const { session, wallets, status, error, connect, disconnect, refreshWallets } = wallet;
  const [copiedKeyHash, setCopiedKeyHash] = useState(false);

  const handleCopyKeyHash = async () => {
    if (!session?.paymentKeyHash) return;
    try {
      await navigator.clipboard.writeText(session.paymentKeyHash);
      setCopiedKeyHash(true);
      window.setTimeout(() => setCopiedKeyHash(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={session ? `Connected to ${session.walletName}` : "Connect a Cardano wallet"}
      subtitle={
        session
          ? `Targeting Cardano ${expectedNetwork}. Wallet permissions stay in your browser.`
          : `Choose an installed CIP-30 wallet configured for Cardano ${expectedNetwork}.`
      }
    >
      <div className="stack-md">
        {error ? (
          <Notice tone="danger" title={error.title}>
            <div className="stack-sm">
              <p>{error.message}</p>
              <p>{error.action}</p>
            </div>
          </Notice>
        ) : null}

        {session ? (
          <div className="stack-md">
            {session.isWrongNetwork ? (
              <Notice
                tone="danger"
                title={
                  session.isMainnetWarning
                    ? "Mainnet wallet detected"
                    : session.networkCorroboration === "unverified"
                      ? "Wallet network could not be verified"
                      : `Wrong network (expected ${expectedNetwork})`
                }
              >
                {session.networkWarningDetail ??
                  (session.isMainnetWarning
                    ? "Switch your wallet extension to Cardano Preprod before signing any transaction. Cardao Build uses Preprod test funds only."
                    : `Switch your wallet extension to Cardano ${expectedNetwork} and reconnect before signing.`)}
              </Notice>
            ) : null}

            {session.balanceReadError ? (
              <Notice tone="warning" title="Balance unavailable">
                {session.balanceReadError}
              </Notice>
            ) : null}

            {session.isPureCosigner && !session.isWrongNetwork ? (
              <Notice tone="info" title="Pure cosigner mode (0 tADA balance)">
                This wallet has no UTxOs. You cannot fund campaigns or pay network fees from it,
                but you can still inspect and cosign multi-approver payouts and early refunds when
                another wallet pays the network fee and collateral.
              </Notice>
            ) : null}

            <dl className="kv-list">
              <dt>Wallet</dt>
              <dd>{session.walletName}</dd>
              <dt>Network</dt>
              <dd>
                {session.networkId === 0 ? "Testnet (networkId 0)" : "Mainnet (networkId 1)"}
                {typeof session.networkMagic === "number" ? ` · magic ${session.networkMagic}` : ""}
              </dd>
              <dt>Address</dt>
              <dd className="mono" title={session.address}>
                {shortenAddress(session.address, 16, 12)}
                {session.addresses.length > 1 ? ` (+${session.addresses.length - 1} more)` : ""}
              </dd>
              <dt>Payment key hash</dt>
              <dd className="mono" title={session.paymentKeyHash ?? undefined}>
                {session.paymentKeyHash ? shortenHash(session.paymentKeyHash, 12, 10) : "Unavailable"}
              </dd>
              <dt>Balance</dt>
              <dd className="tabular">
                {session.balanceReadError
                  ? "Unavailable"
                  : formatAda(session.balanceLovelace, {
                      unit: session.networkId === 1 ? "ADA" : "tADA",
                    })}
              </dd>
              <dt>UTxOs</dt>
              <dd className="tabular">
                {session.balanceReadError ? "Unavailable" : session.utxoCount}
              </dd>
            </dl>

            <div className="row-actions">
              {session.paymentKeyHash ? (
                <Button variant="secondary" size="sm" onClick={() => void handleCopyKeyHash()}>
                  {copiedKeyHash ? "Copied key hash" : "Copy key hash"}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void wallet.refreshSession();
                }}
              >
                Refresh balance
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  disconnect();
                  onClose();
                }}
              >
                Disconnect wallet
              </Button>
            </div>
            <span className="sr-only" role="status">
              {copiedKeyHash ? "Payment key hash copied to clipboard." : ""}
            </span>
          </div>
        ) : wallets.length === 0 ? (
          <div className="stack-md">
            <Notice tone="warning" title="No CIP-30 wallet found">
              No Cardano wallet extension exposed window.cardano in this browser. Install a
              CIP-30 wallet such as Eternl, Lace, or Yoroi, switch it to Preprod, and check again.
            </Notice>
            <div className="row-actions">
              <Button variant="secondary" onClick={refreshWallets}>
                Check for wallets again
              </Button>
            </div>
          </div>
        ) : (
          <div className="wallet-list">
            {wallets.map((ext) => (
              <button
                key={ext.id}
                type="button"
                className="wallet-option"
                disabled={status === "connecting"}
                onClick={async () => {
                  const ok = await connect(ext.id);
                  if (ok) onClose();
                }}
              >
                <span className="wallet-option__identity">
                  {ext.icon ? (
                    <img
                      className="wallet-option__icon"
                      src={ext.icon}
                      alt=""
                      width={24}
                      height={24}
                    />
                  ) : null}
                  <span>
                    <span className="wallet-option__name">{ext.name}</span>
                    {ext.apiVersion ? (
                      <span className="wallet-option__meta"> (CIP-30 v{ext.apiVersion})</span>
                    ) : null}
                  </span>
                </span>
                <span className="wallet-option__meta">
                  {status === "connecting" ? "Connecting..." : "Connect"}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
