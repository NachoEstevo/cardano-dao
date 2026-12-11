import { useState } from "react";

import { validateProviderKey, type ProviderPlan } from "../chain/config";
import { formatAda, shortenAddress } from "../chain/format";
import {
  verifyMeshProtocolRead,
  type ChainTipSnapshot,
  type ProtocolReadiness,
} from "../chain/provider";
import { Button, Card, Field, Notice, TxStatus, type TxLifecycleState } from "../ui";
import { buildAndSignSimpleTx } from "../wallet/cip30";
import { mapChainError, type MappedError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";

export interface NetworkWorkbenchProps {
  readonly providerPlan: ProviderPlan;
  readonly tip: ChainTipSnapshot | null;
  readonly tipLoading: boolean;
  readonly tipError: MappedError | null;
  readonly onRefreshTip: () => void;
  readonly runtimeDemeterKey: string;
  readonly onApplyDemeterKey: (key: string) => void;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
}

export function NetworkWorkbench({
  providerPlan,
  tip,
  tipLoading,
  tipError,
  onRefreshTip,
  runtimeDemeterKey,
  onApplyDemeterKey,
  wallet,
  onOpenWalletDialog,
}: NetworkWorkbenchProps) {
  const [keyInput, setKeyInput] = useState(runtimeDemeterKey);
  const [keyError, setKeyError] = useState<string | undefined>(undefined);

  const [protocol, setProtocol] = useState<ProtocolReadiness | null>(null);
  const [protocolBusy, setProtocolBusy] = useState(false);
  const [protocolError, setProtocolError] = useState<MappedError | null>(null);

  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });

  const handleCheckProtocol = async () => {
    setProtocolBusy(true);
    setProtocolError(null);
    try {
      const result = await verifyMeshProtocolRead(providerPlan);
      setProtocol(result.protocol);
    } catch (err) {
      setProtocolError(mapChainError(err));
    } finally {
      setProtocolBusy(false);
    }
  };

  const handleApplyKey = () => {
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setKeyError(undefined);
      onApplyDemeterKey("");
      return;
    }
    const check = validateProviderKey(trimmed, providerPlan.network);
    if (!check.ok) {
      setKeyError(check.error);
      return;
    }
    setKeyError(undefined);
    onApplyDemeterKey(check.key);
  };

  const handleSignSelfTestTx = async () => {
    const session = wallet.session;
    if (!session || providerPlan.network === "mainnet") return;
    setTxState({
      phase: "building",
      label: "Loading MeshJS in the browser and reading Preprod parameters...",
    });
    try {
      setTxState({
        phase: "awaiting-signature",
        label: "Approve the 2 tADA self-transfer in your wallet. It will not be submitted.",
      });
      const signed = await buildAndSignSimpleTx({
        api: session.api,
        expectedNetwork: "preprod",
        providerPlan,
        lovelace: 2_000_000n,
      });
      setTxState({
        phase: "signed",
        txHash: signed.txHash,
        feeLovelace: signed.feeLovelace,
        note: "Signed locally and intentionally not submitted so no test ADA was spent.",
      });
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err) });
    }
  };

  return (
    <section id="network" className="section" aria-labelledby="network-title">
      <div className="container">
        <header className="section__header">
          <h2 id="network-title" className="section__title">
            Preprod connection and wallet readiness
          </h2>
          <p className="section__subtitle">
            Cardao Build talks directly to a Cardano endpoint without a custom backend. Use the
            zero-config Koios Preprod fallback, a local devnet through root .env, a standard
            Blockfrost project_id, or a Demeter key.
          </p>
        </header>

        <div className="workbench-grid">
          <Card
            title="Chain provider"
            subtitle={providerPlan.detail}
            action={
              <Button variant="secondary" size="sm" onClick={onRefreshTip} loading={tipLoading}>
                Refresh tip
              </Button>
            }
          >
            <div className="stack-md">
              <dl className="kv-list">
                <dt>Target network</dt>
                <dd>{providerPlan.network}</dd>
                <dt>Active source</dt>
                <dd>{providerPlan.label}</dd>
                <dt>Latest block</dt>
                <dd className="tabular">
                  {tip?.height != null ? `#${tip.height.toLocaleString("en-US")}` : "Not loaded"}
                </dd>
                <dt>Epoch and slot</dt>
                <dd className="tabular">
                  {tip?.epoch != null && tip?.slot != null
                    ? `Epoch ${tip.epoch}, slot ${tip.slot.toLocaleString("en-US")}`
                    : "Waiting for chain tip"}
                </dd>
              </dl>

              {tipError ? (
                <Notice tone="danger" title={tipError.title}>
                  <p>{tipError.message}</p>
                  <p>{tipError.action}</p>
                </Notice>
              ) : null}

              <div className="row-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCheckProtocol}
                  loading={protocolBusy}
                >
                  {protocolBusy ? "Loading MeshJS..." : "Verify Mesh protocol parameters"}
                </Button>
              </div>

              {protocolError ? (
                <Notice tone="danger" title={protocolError.title}>
                  <p>{protocolError.message}</p>
                  <p>{protocolError.action}</p>
                </Notice>
              ) : null}

              {protocol ? (
                <Notice tone="success" title={`MeshJS read epoch ${protocol.epoch} parameters`}>
                  <p className="tabular">
                    Max tx size: {protocol.maxTxSize.toLocaleString("en-US")} bytes. UTxO deposit:{" "}
                    {protocol.coinsPerUtxoSize.toLocaleString("en-US")} lovelace/byte. Base fee:{" "}
                    {protocol.minFeeB.toLocaleString("en-US")} + {protocol.minFeeA}/byte.
                  </p>
                </Notice>
              ) : null}

              {providerPlan.kind !== "devnet" ? (
                <div className="stack-sm">
                  <Field
                    label="Optional Blockfrost project_id or Demeter key (session only)"
                    type="password"
                    autoComplete="off"
                    placeholder="preprod... or dmtr_..."
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    error={keyError}
                    hint="Kept in browser memory for this tab only and never saved to tracked files. Supports standard Blockfrost project_id or Demeter keys."
                  />
                  <div className="row-actions">
                    <Button variant="secondary" size="sm" onClick={handleApplyKey}>
                      Use session key
                    </Button>
                    {runtimeDemeterKey ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setKeyInput("");
                          setKeyError(undefined);
                          onApplyDemeterKey("");
                        }}
                      >
                        Clear key
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </Card>

          <Card
            title="Wallet and campaign status"
            subtitle="CIP-30 browser wallet connection for Preprod test funds"
            action={
              <Button variant="primary" size="sm" onClick={onOpenWalletDialog}>
                {wallet.session ? "Manage wallet" : "Connect wallet"}
              </Button>
            }
          >
            <div className="stack-md">
              <Notice tone="info" title="No live campaigns deployed yet">
                On-chain campaign validators are under active development and unaudited. Only use
                Preprod test funds. Real campaign lists will appear here once contracts are
                deployed.
              </Notice>

              {wallet.session ? (
                <div className="stack-md">
                  <dl className="kv-list">
                    <dt>Connected wallet</dt>
                    <dd>{wallet.session.walletName}</dd>
                    <dt>Address</dt>
                    <dd className="mono" title={wallet.session.address}>
                      {shortenAddress(wallet.session.address, 14, 10)}
                    </dd>
                    <dt>Balance</dt>
                    <dd className="tabular">
                      {wallet.session.balanceReadError
                        ? "Unavailable"
                        : formatAda(wallet.session.balanceLovelace, {
                            unit: wallet.session.networkId === 1 ? "ADA" : "tADA",
                          })}
                    </dd>
                    <dt>Network check</dt>
                    <dd>
                      {wallet.session.isWrongNetwork ? (
                        <span className="status-text status-text--danger">
                          {wallet.session.isMainnetWarning
                            ? `Mainnet (switch to ${providerPlan.network})`
                            : `Wrong network (switch to ${providerPlan.network})`}
                        </span>
                      ) : (
                        <span className="status-text status-text--ok">
                          {providerPlan.network} ready (networkId {wallet.session.networkId})
                        </span>
                      )}
                    </dd>
                  </dl>

                  <div className="row-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        providerPlan.network === "mainnet" ||
                        wallet.session.isWrongNetwork ||
                        txState.phase === "building" ||
                        txState.phase === "awaiting-signature"
                      }
                      onClick={handleSignSelfTestTx}
                    >
                      Test wallet signature (not submitted)
                    </Button>
                    <Button variant="ghost" size="sm" onClick={wallet.disconnect}>
                      Disconnect
                    </Button>
                  </div>

                  <TxStatus state={txState} />
                </div>
              ) : (
                <p className="outcome-summary">
                  Connect a CIP-30 wallet (Eternl, Lace, Yoroi, or Vespr) on Cardano Preprod to
                  inspect your bech32 address, verify balance, and test lazy MeshJS transaction
                  signing.
                </p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}
