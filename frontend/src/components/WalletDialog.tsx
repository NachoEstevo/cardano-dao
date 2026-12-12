import { formatAda } from "../chain/format";
import { Button, CopyButton, Dialog, Icon, Notice } from "../ui";
import type { ConnectedWalletSession } from "../wallet/cip30";
import type { UseWalletResult } from "../wallet/useWallet";
import { Avatar } from "./Avatar";
import { AddressText } from "./campaign/Receipt";

export interface WalletDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly wallet: UseWalletResult;
  readonly expectedNetwork: string;
}

const WALLET_SITES = [
  { name: "Eternl", href: "https://eternl.io" },
  { name: "Lace", href: "https://www.lace.io" },
  { name: "Yoroi", href: "https://yoroi-wallet.com" },
] as const;

export function WalletDialog({ open, onClose, wallet, expectedNetwork }: WalletDialogProps) {
  const { session, wallets, status, error, connect } = wallet;
  const network = `Cardano ${expectedNetwork.charAt(0).toUpperCase()}${expectedNetwork.slice(1)}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={session ? session.walletName : "Connect your wallet"}
      subtitle={session?.isWrongNetwork ? undefined : session ? network : `On ${network}, with test ada only.`}
    >
      <div className="stack-md">
        {error ? (
          <Notice tone="danger" title={error.title}>
            <p>{error.message}</p>
            <p>{error.action}</p>
          </Notice>
        ) : null}

        {session ? (
          <Connected session={session} wallet={wallet} network={network} onClose={onClose} />
        ) : wallets.length === 0 ? (
          <NoWallet onCheck={wallet.refreshWallets} />
        ) : (
          <ul>
            {wallets.map((extension) => (
              <li key={extension.id}>
                <button
                  type="button"
                  className="wallet-option"
                  disabled={status === "connecting"}
                  onClick={async () => {
                    if (await connect(extension.id)) onClose();
                  }}
                >
                  {extension.icon ? (
                    <img className="wallet-option__icon" src={extension.icon} alt="" width={40} height={40} />
                  ) : (
                    <Avatar seed={extension.id} size={40} />
                  )}
                  {extension.name}
                  <span className="wallet-option__go">
                    {status === "connecting" ? "Connecting" : <Icon icon="next" size={20} />}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function NoWallet({ onCheck }: { readonly onCheck: () => void }) {
  return (
    <>
      <p>There is no Cardano wallet in this browser. Get one and switch it to Preprod.</p>
      <ul>
        {WALLET_SITES.map(({ name, href }) => (
          <li key={name}>
            <a className="wallet-option" href={href} target="_blank" rel="noreferrer noopener">
              {name}
              <span className="wallet-option__go">
                <Icon icon="external" size={18} />
              </span>
            </a>
          </li>
        ))}
      </ul>
      <p className="text-muted">On a phone, open this page inside your wallet app.</p>
      <Button variant="primary" onClick={onCheck}>
        Check again
      </Button>
    </>
  );
}

function Connected({ session, wallet, network, onClose }: {
  readonly session: ConnectedWalletSession;
  readonly wallet: UseWalletResult;
  readonly network: string;
  readonly onClose: () => void;
}) {
  return (
    <>
      {session.isWrongNetwork ? (
        <Notice
          tone="danger"
          title={
            session.isMainnetWarning
              ? "This wallet is on Mainnet"
              : session.networkCorroboration === "unverified"
                ? "We could not verify the network of this wallet"
                : "This wallet is on another network"
          }
        >
          {session.networkWarningDetail ?? `Switch it to ${network} and connect again. Cardao Build only uses test ada.`}
        </Notice>
      ) : null}

      <div className="wallet-me">
        <Avatar seed={session.address} size={64} />
        <div className="stack-xs">
          <p className="figure wallet-me__balance">
            {session.balanceReadError
              ? "Balance unavailable"
              : formatAda(session.balanceLovelace, { unit: session.networkId === 1 ? "ADA" : "tADA" })}
          </p>
          <AddressText address={session.address} />
        </div>
      </div>

      {session.balanceReadError ? (
        <p className="field__error" role="alert">
          {session.balanceReadError}
        </p>
      ) : session.isPureCosigner && !session.isWrongNetwork ? (
        <p>This wallet is empty. It can sign as an approver while someone else pays the fee.</p>
      ) : null}

      {session.paymentKeyHash ? (
        <div className="stack-xs">
          <p>Share only your public payment key hash with the sponsor. Never share your recovery phrase or signing key.</p>
          <CopyButton value={session.paymentKeyHash} label="Copy public key hash" variant="secondary" size="md" />
        </div>
      ) : null}

      <div className="row-actions">
        <button type="button" className="link" onClick={() => void wallet.refreshSession()}>
          Refresh balance
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            wallet.disconnect();
            onClose();
          }}
        >
          Disconnect
        </button>
      </div>
    </>
  );
}
