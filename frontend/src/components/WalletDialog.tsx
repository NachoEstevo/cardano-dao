import { formatAda, shortenAddress } from "../chain/format";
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
            {session.isMainnetWarning ? (
              <Notice tone="danger" title="Mainnet wallet detected">
                Switch your wallet extension to Cardano Preprod before signing any transaction.
                Cardao Build uses Preprod test funds only.
              </Notice>
            ) : null}

            <dl className="kv-list">
              <dt>Wallet</dt>
              <dd>{session.walletName}</dd>
              <dt>Network</dt>
              <dd>
                {session.networkId === 0 ? "Testnet (networkId 0)" : "Mainnet (networkId 1)"}
              </dd>
              <dt>Address</dt>
              <dd className="mono" title={session.address}>
                {shortenAddress(session.address, 16, 12)}
              </dd>
              <dt>Balance</dt>
              <dd className="tabular">
                {formatAda(session.balanceLovelace, {
                  unit: session.networkId === 1 ? "ADA" : "tADA",
                })}
              </dd>
              <dt>UTxOs</dt>
              <dd className="tabular">{session.utxoCount}</dd>
            </dl>

            <div className="row-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  void wallet.refreshSession();
                }}
              >
                Refresh balance
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  disconnect();
                  onClose();
                }}
              >
                Disconnect wallet
              </Button>
            </div>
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
