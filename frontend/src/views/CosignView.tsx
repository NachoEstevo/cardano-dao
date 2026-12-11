import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import type { CosignInspection, CosignNetwork, LiveCampaign } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatUtcDateTime,
  sanitizeOnChainText,
  shortenAddress,
  shortenHash,
} from "../chain/format";
import type { ResolvedProtocolState, SessionProtocolOverride } from "../chain/protocol";
import { createMeshProvider } from "../chain/provider";
import { resolveCosignNetwork } from "../components/campaign/campaignViewModel";
import {
  buildSecurityChecklist,
  mergeVerifiedWitness,
  parseCosignInput,
  resolveAndInspectCosignTx,
  type CosignResolutionResult,
} from "../components/cosign/cosignHelpers";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import {
  Badge,
  Button,
  Card,
  Notice,
  Table,
  TxStatus,
  type TableColumn,
  type TxLifecycleState,
} from "../ui";
import { loadOffChainLibrary } from "../lib/offchain";
import { signPartialTx, verifyWalletIdentityBeforeSign } from "../wallet/cip30";
import { mapChainError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";

export interface CosignViewProps {
  readonly initialFragment: string | null;
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly protocolOverride: SessionProtocolOverride | null;
  readonly onApplyProtocolOverride: (override: SessionProtocolOverride | null) => void;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  /** Optional pre-computed inspection result for deterministic tests. */
  readonly initialResult?: CosignResolutionResult | null;
}

export function CosignView({
  initialFragment,
  providerPlan,
  protocolState,
  protocolOverride,
  onApplyProtocolOverride,
  runtimeProviderKey,
  onApplyProviderKey,
  wallet,
  onOpenWalletDialog,
  initialResult,
}: CosignViewProps) {
  const unit = adaUnitForNetwork(providerPlan.network);
  const expectedCosignNet: CosignNetwork = resolveCosignNetwork(
    providerPlan.network,
    providerPlan.kind === "devnet",
  );

  const [rawInput, setRawInput] = useState(initialFragment ?? "");
  const [parseError, setParseError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [result, setResult] = useState<CosignResolutionResult | null>(initialResult ?? null);
  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });
  const [copiedMode, setCopiedMode] = useState<"json" | "link" | null>(null);
  const [shareLinks, setShareLinks] = useState<{
    readonly envelopeJson: string;
    readonly fragment: string | null;
    readonly fragmentError: string | null;
  } | null>(null);

  const myKeyHash = wallet.session?.paymentKeyHash?.toLowerCase() ?? null;
  const myKeyHashes = useMemo(() => {
    const hashes = new Set<string>();
    if (myKeyHash) hashes.add(myKeyHash);
    for (const h of wallet.session?.paymentKeyHashes ?? []) hashes.add(h.toLowerCase());
    return Array.from(hashes);
  }, [myKeyHash, wallet.session?.paymentKeyHashes]);
  const myUtxoOutpoints = wallet.session?.utxoOutpoints ?? [];
  const myCollateralOutpoints = wallet.session?.collateralOutpoints ?? [];

  const updateShareArtifacts = useCallback(
    async (cbor: string) => {
      const offchain = await loadOffChainLibrary();
      const envelopeJson = offchain.encodeCosignEnvelope({
        v: 1,
        network: expectedCosignNet,
        cbor,
      });
      let fragment: string | null = null;
      let fragmentError: string | null = null;
      try {
        fragment = offchain.encodeCosignFragment(cbor);
      } catch (err) {
        fragmentError =
          err instanceof Error ? err.message : "Transaction is too large for a URL link.";
      }
      setShareLinks({ envelopeJson, fragment, fragmentError });
    },
    [expectedCosignNet],
  );

  const runInspection = useCallback(
    async (inputText: string) => {
      setParseError(null);
      setTxState({ phase: "idle" });

      const parsed = await parseCosignInput(inputText);
      if (!parsed.ok) {
        setParseError(parsed.error);
        setResult(null);
        setShareLinks(null);
        return;
      }

      if (protocolState.status !== "ready") {
        setParseError(
          "Configure a live protocol deployment above so this inspector can independently verify the raw CBOR against the live on-chain campaign UTxO.",
        );
        setResult(null);
        setShareLinks(null);
        return;
      }

      setInspecting(true);
      try {
        const res = await resolveAndInspectCosignTx({
          cbor: parsed.cbor,
          envelopeNetwork: parsed.envelopeNetwork,
          protocol: protocolState.protocol,
          providerPlan,
          approverKeyHash: myKeyHash ?? undefined,
          approverKeyHashes: myKeyHashes,
          walletUtxoOutpoints: myUtxoOutpoints,
          walletCollateralOutpoints: myCollateralOutpoints,
        });
        setResult(res);
        await updateShareArtifacts(parsed.cbor);
      } finally {
        setInspecting(false);
      }
    },
    [
      protocolState,
      providerPlan,
      myKeyHash,
      myKeyHashes,
      myUtxoOutpoints,
      myCollateralOutpoints,
      updateShareArtifacts,
    ],
  );

  // Sync deep-link fragment `#cosign=<base64url>` whenever route changes.
  useEffect(() => {
    if (initialFragment && initialFragment !== rawInput) {
      setRawInput(initialFragment);
    }
  }, [initialFragment, rawInput]);

  // Auto-inspect when opened via `#cosign=<base64url>` once protocol is ready.
  useEffect(() => {
    if (initialResult !== undefined) return;
    if (initialFragment && protocolState.status === "ready") {
      void runInspection(initialFragment);
    }
  }, [initialFragment, initialResult, protocolState.status, runInspection]);

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawInput(text);
    if (protocolState.status === "ready") {
      void runInspection(text);
    }
  };

  const inspection: CosignInspection | null = result?.inspection ?? null;
  const matchedCampaign: LiveCampaign | null = result?.matchedCampaign ?? null;
  const walletOwnsSpentInputs = Boolean(
    inspection?.spendsApproverInputs || result?.walletOwnsSpentInputs,
  );
  const checklist = useMemo(
    () =>
      inspection
        ? buildSecurityChecklist(inspection, myKeyHash, {
            walletOwnsSpentInputs,
            walletOwnedSpentRefs: result?.walletOwnedSpentRefs,
            checkedKeyCount: myKeyHashes.length,
          })
        : [],
    [inspection, myKeyHash, walletOwnsSpentInputs, result?.walletOwnedSpentRefs, myKeyHashes.length],
  );

  const networkMismatch =
    result?.envelopeNetwork !== null &&
    result?.envelopeNetwork !== undefined &&
    result.envelopeNetwork !== expectedCosignNet;

  const myKeyHashSet = useMemo(() => new Set(myKeyHashes), [myKeyHashes]);
  const myWalletIsMissingApprover = Boolean(
    inspection?.missingApprovers.some((h) => myKeyHashSet.has(h.toLowerCase())),
  );
  const myWalletAlreadySigned = Boolean(
    inspection?.signedApprovers.some((h) => myKeyHashSet.has(h.toLowerCase())),
  );

  const isBusy =
    txState.phase === "building" ||
    txState.phase === "awaiting-signature" ||
    txState.phase === "submitting";

  // Strictly block Sign on ANY blocking issue, own-wallet input/collateral match, or wrong network.
  const canSign =
    Boolean(inspection?.ok) &&
    !walletOwnsSpentInputs &&
    !networkMismatch &&
    Boolean(wallet.session) &&
    !wallet.session?.isWrongNetwork &&
    myWalletIsMissingApprover &&
    !isBusy;

  const canSubmit =
    Boolean(inspection?.ok) &&
    Boolean(inspection?.quorumMet) &&
    !networkMismatch &&
    protocolState.status === "ready" &&
    !isBusy;

  const handleSign = async () => {
    if (!canSign || !result || !inspection?.txHash || !wallet.session) return;
    setTxState({
      phase: "awaiting-signature",
      label: `Sign as approver in ${wallet.session.walletName} (partial signature only; 0 ${unit} pure-cosigner wallets supported).`,
    });

    try {
      // Re-verify wallet network and active account right before prompting to sign (anti-TOCTOU).
      await verifyWalletIdentityBeforeSign(wallet.session.api, {
        expectedNetwork: providerPlan.network,
        expectedChangeAddressHex: wallet.session.rawChangeAddressHex,
      });

      const witnessCbor = await signPartialTx(wallet.session.api, result.cbor);
      const mergedCbor = await mergeVerifiedWitness({
        baseCbor: result.cbor,
        expectedTxHash: inspection.txHash,
        witnessCbor,
        knownUtxos: result.knownUtxos,
      });

      if (protocolState.status === "ready") {
        const rechecked = await resolveAndInspectCosignTx({
          cbor: mergedCbor,
          envelopeNetwork: result.envelopeNetwork,
          protocol: protocolState.protocol,
          providerPlan,
          approverKeyHash: myKeyHash ?? undefined,
          approverKeyHashes: myKeyHashes,
          walletUtxoOutpoints: myUtxoOutpoints,
          walletCollateralOutpoints: myCollateralOutpoints,
          liveCampaignOverride: result.matchedCampaign ?? undefined,
          knownUtxosOverride: result.knownUtxos,
        });
        setResult(rechecked);
        await updateShareArtifacts(mergedCbor);
        setTxState({
          phase: "signed",
          txHash: inspection.txHash,
          feeLovelace: inspection.fee ?? 0n,
          note: rechecked.inspection?.quorumMet
            ? "Your signature was merged and quorum is now met. You can submit the transaction below."
            : "Your signature was merged with txHash unchanged. Share the updated envelope or link with remaining approvers.",
        });
      }
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err) });
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit || !result || !inspection?.txHash) return;
    setTxState({ phase: "submitting", txHash: inspection.txHash });
    try {
      const [provider, offchain] = await Promise.all([
        createMeshProvider(providerPlan),
        loadOffChainLibrary(),
      ]);
      const submittedHash = await offchain.submitSignedTx({
        tx: result.cbor,
        provider,
        network: providerPlan.network,
      });
      setTxState({
        phase: "confirmed",
        txHash: submittedHash,
        feeLovelace: inspection.fee ?? undefined,
      });
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err) });
    }
  };

  const copyText = async (value: string, mode: "json" | "link") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      // Clipboard may be unavailable.
    }
  };

  const fullCosignLink =
    shareLinks?.fragment && typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}${shareLinks.fragment}`
      : shareLinks?.fragment ?? null;

  const refundColumns: readonly TableColumn<{ readonly index: number; readonly address: string; readonly lovelace: bigint }>[] = [
    { key: "idx", header: "Output", render: (row) => `Output ${row.index}` },
    {
      key: "addr",
      header: "Recipient address",
      render: (row) => (
        <span className="mono" title={row.address}>
          {shortenAddress(row.address, 14, 10)}
        </span>
      ),
    },
    {
      key: "amount",
      header: `Amount (${unit})`,
      numeric: true,
      render: (row) => formatAda(row.lovelace, { unit }),
    },
  ];

  return (
    <section className="section page-section" aria-labelledby="cosign-title">
      <div className="container stack-lg">
        <header className="page-header">
          <div className="page-header__copy">
            <a className="page-header__back" href="#/campaigns">
              Back to live campaigns
            </a>
            <h1 id="cosign-title" className="page-header__title">
              Independent cosign inspector
            </h1>
            <p className="page-header__subtitle">
              Verify a multi-approver Pay or early Refund transaction directly from raw CBOR against
              the live on-chain campaign UTxO. Never trust a pasted summary. Approvers with 0{" "}
              {unit} and no collateral can inspect and sign safely.
            </p>
          </div>
        </header>

        {protocolState.status !== "ready" ? (
          <ProtocolConfigPanel
            protocolState={protocolState}
            override={protocolOverride}
            onApplyOverride={onApplyProtocolOverride}
            providerPlan={providerPlan}
            runtimeProviderKey={runtimeProviderKey}
            onApplyProviderKey={onApplyProviderKey}
          />
        ) : null}

        <Card
          title="Load cosign payload"
          subtitle="Paste a JSON envelope ({ v: 1, network, cbor }), a #cosign=<base64url> link, or raw CBOR hex"
        >
          <div className="stack-md">
            {initialFragment ? (
              <Notice tone="info" title="Loaded from #cosign= URL fragment">
                Raw transaction CBOR was decoded from the URL hash fragment (never sent to a web
                server). Review every security check below before signing.
              </Notice>
            ) : null}

            <div className="field">
              <label className="field__label" htmlFor="cosign-payload-input">
                Cosign JSON envelope, #cosign= link, or raw CBOR hex
              </label>
              <textarea
                id="cosign-payload-input"
                className="field__input field__textarea mono"
                rows={4}
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder='{"v":1,"network":"preprod","cbor":"84a900..."}'
              />
            </div>

            {parseError ? (
              <Notice tone="danger" title="Could not parse cosign payload">
                <p>{parseError}</p>
              </Notice>
            ) : null}

            <div className="row-actions">
              <Button
                variant="primary"
                onClick={() => void runInspection(rawInput)}
                loading={inspecting}
                disabled={!rawInput.trim() || inspecting}
              >
                {inspecting ? "Inspecting raw CBOR..." : "Verify raw CBOR against chain"}
              </Button>

              <label className="btn btn--secondary btn--md" style={{ cursor: "pointer" }}>
                Upload .json file
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleFileUpload(e)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>
        </Card>

        {result?.blockingError ? (
          <Notice tone="danger" title="Verification blocked">
            <p>{result.blockingError}</p>
          </Notice>
        ) : null}

        {inspection ? (
          <div className="detail-grid">
            <div className="stack-lg">
              {networkMismatch ? (
                <Notice tone="danger" title="Envelope network mismatch">
                  The envelope declares network &quot;{result?.envelopeNetwork}&quot;, but this app
                  is connected to &quot;{expectedCosignNet}&quot;. Signing and submission are
                  blocked.
                </Notice>
              ) : null}

              {walletOwnsSpentInputs ? (
                <Notice
                  tone="danger"
                  title="WARNING: Transaction spends your connected wallet UTxO or collateral"
                >
                  An input or collateral input in this transaction belongs to your connected
                  approver wallet
                  {result?.walletOwnedSpentRefs && result.walletOwnedSpentRefs.length > 0
                    ? ` (${result.walletOwnedSpentRefs.join("; ")})`
                    : ""}
                  . A pure cosigner must never contribute UTxOs or collateral. Signing is blocked.
                </Notice>
              ) : null}

              {!inspection.ok ? (
                <Notice
                  tone="danger"
                  title={`Verification failed (${inspection.issues.length} blocking ${
                    inspection.issues.length === 1 ? "issue" : "issues"
                  })`}
                >
                  <ul className="stack-xs" style={{ paddingLeft: "18px" }}>
                    {inspection.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </Notice>
              ) : (
                <Notice tone="success" title="All independent raw-CBOR checks passed">
                  Every output position, address, lovelace amount, datum transition, signature, and
                  collateral safety flag verified against the live on-chain campaign UTxO.
                </Notice>
              )}

              <Card
                title="Security verification checklist"
                subtitle="Derived strictly from raw CBOR bytes and live on-chain state"
                action={
                  <Badge
                    tone={
                      inspection.ok && !walletOwnsSpentInputs && !networkMismatch
                        ? "success"
                        : "danger"
                    }
                  >
                    {inspection.ok && !walletOwnsSpentInputs && !networkMismatch
                      ? "Safe to cosign"
                      : "Blocked"}
                  </Badge>
                }
              >
                <ul className="checklist">
                  {checklist.map((item) => (
                    <li
                      key={item.id}
                      className={
                        item.status === "fail"
                          ? "checklist__item checklist__item--fail"
                          : item.status === "warn"
                            ? "checklist__item checklist__item--warn"
                            : "checklist__item"
                      }
                    >
                      <div className="checklist__copy">
                        <span className="checklist__title">{item.label}</span>
                        <span className="checklist__detail">{item.detail}</span>
                      </div>
                      <Badge
                        tone={
                          item.status === "pass"
                            ? "success"
                            : item.status === "warn"
                              ? "warning"
                              : "danger"
                        }
                      >
                        {item.status === "pass" ? "PASS" : item.status === "warn" ? "CHECK" : "FAIL"}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card
                title="Decoded transaction payouts"
                subtitle={
                  matchedCampaign
                    ? `Campaign: ${sanitizeOnChainText(matchedCampaign.campaign.terms.title)}`
                    : "Verified on-chain outputs"
                }
              >
                <div className="stack-md">
                  <dl className="kv-list">
                    <dt>Action</dt>
                    <dd>
                      {inspection.action === "pay"
                        ? `Pay Milestone ${
                            inspection.milestoneIndex !== null ? inspection.milestoneIndex + 1 : "?"
                          }${inspection.closesCampaign ? " (final milestone, closes campaign)" : ""}`
                        : inspection.action === "early-refund"
                          ? "Early Refund (closes campaign)"
                          : "Unrecognized"}
                    </dd>
                    <dt>Immutable tx hash</dt>
                    <dd className="mono" title={inspection.txHash ?? undefined}>
                      {inspection.txHash ? shortenHash(inspection.txHash, 16, 12) : "Unavailable"}
                    </dd>
                    <dt>Network fee</dt>
                    <dd className="tabular">
                      {inspection.fee !== null ? formatAda(inspection.fee, { unit }) : "Unavailable"}{" "}
                      (paid by initiator)
                    </dd>
                    <dt>Valid until (UTC)</dt>
                    <dd className="tabular">
                      {inspection.validUntil !== null
                        ? formatUtcDateTime(inspection.validUntil)
                        : "Unbounded"}
                    </dd>
                    {inspection.evidence !== null ? (
                      <>
                        <dt>Delivery evidence</dt>
                        <dd className="mono">
                          <bdi>{sanitizeOnChainText(inspection.evidence)}</bdi>
                        </dd>
                      </>
                    ) : null}
                    {inspection.payouts.developer ? (
                      <>
                        <dt>Developer payout (Output 1)</dt>
                        <dd className="tabular">
                          {formatAda(inspection.payouts.developer.lovelace, { unit })} to{" "}
                          <span className="mono" title={inspection.payouts.developer.address}>
                            {shortenAddress(inspection.payouts.developer.address, 14, 10)}
                          </span>
                        </dd>
                      </>
                    ) : null}
                    {inspection.payouts.protocolFee ? (
                      <>
                        <dt>Protocol fee (Output 2)</dt>
                        <dd className="tabular">
                          {formatAda(inspection.payouts.protocolFee.lovelace, { unit })} to{" "}
                          <span className="mono" title={inspection.payouts.protocolFee.address}>
                            {shortenAddress(inspection.payouts.protocolFee.address, 14, 10)}
                          </span>
                        </dd>
                      </>
                    ) : null}
                    {inspection.payouts.sponsorReserve ? (
                      <>
                        <dt>Sponsor reserve (Output 0)</dt>
                        <dd className="tabular">
                          {formatAda(inspection.payouts.sponsorReserve.lovelace, { unit })} to{" "}
                          <span className="mono" title={inspection.payouts.sponsorReserve.address}>
                            {shortenAddress(inspection.payouts.sponsorReserve.address, 14, 10)}
                          </span>
                        </dd>
                      </>
                    ) : null}
                  </dl>

                  {inspection.payouts.refunds.length > 0 ? (
                    <Table
                      ariaLabel="Verified contributor refund outputs"
                      columns={refundColumns}
                      rows={inspection.payouts.refunds.map((r, idx) => ({
                        index: idx + 1,
                        address: r.address,
                        lovelace: r.lovelace,
                      }))}
                      getRowKey={(row) => `refund-${row.index}`}
                    />
                  ) : null}
                </div>
              </Card>
            </div>

            <div className="stack-lg">
              <Card
                title="Approver signatures"
                subtitle={`${inspection.signedApprovers.length} of ${inspection.requiredApprovers.length} required approvers signed`}
                action={
                  <Badge tone={inspection.quorumMet ? "success" : "warning"}>
                    {inspection.quorumMet ? "Quorum met" : "Awaiting signatures"}
                  </Badge>
                }
              >
                <div className="stack-md">
                  <div className="approver-list">
                    {inspection.requiredApprovers.map((hash) => {
                      const signed = inspection.signedApprovers.includes(hash);
                      const isMine = myKeyHashSet.has(hash.toLowerCase());
                      return (
                        <div key={hash} className="approver-row">
                          <span className="mono" title={hash}>
                            {shortenHash(hash, 12, 10)}{" "}
                            {isMine ? <Badge tone="info">You</Badge> : null}
                          </span>
                          <Badge tone={signed ? "success" : "warning"}>
                            {signed ? "Signed" : "Missing"}
                          </Badge>
                        </div>
                      );
                    })}
                  </div>

                  {!wallet.session ? (
                    <div className="stack-sm">
                      <p className="field__hint">
                        Connect your approver wallet to sign. Even a wallet with 0 {unit} and no
                        UTxOs can cosign safely.
                      </p>
                      <div className="row-actions">
                        <Button variant="primary" onClick={onOpenWalletDialog}>
                          Connect approver wallet
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="stack-sm">
                      {wallet.session.isPureCosigner ? (
                        <Notice tone="info" title="Pure cosigner wallet connected (0 tADA)">
                          Your wallet holds 0 {unit} and no UTxOs. Signing adds only your Ed25519
                          approver witness without spending any funds.
                        </Notice>
                      ) : null}

                      {myWalletAlreadySigned ? (
                        <Notice tone="success" title="Your wallet has already signed">
                          Your verified Ed25519 signature is already included in this transaction.
                        </Notice>
                      ) : !myWalletIsMissingApprover && !inspection.quorumMet ? (
                        <Notice tone="warning" title="Connected wallet is not a missing approver">
                          Your connected key hash (
                          <span className="mono">
                            {myKeyHash ? shortenHash(myKeyHash, 10, 8) : "unavailable"}
                          </span>
                          ) is not listed among this transaction&apos;s missing required approvers.
                        </Notice>
                      ) : null}

                      <div className="row-actions">
                        <Button
                          variant="primary"
                          disabled={!canSign}
                          loading={txState.phase === "awaiting-signature"}
                          onClick={() => void handleSign()}
                        >
                          {!inspection.ok || walletOwnsSpentInputs || networkMismatch
                            ? "Signing blocked by failed checks"
                            : myWalletAlreadySigned
                              ? "Already signed"
                              : "Sign as approver"}
                        </Button>

                        {inspection.quorumMet ? (
                          <Button
                            variant="primary"
                            disabled={!canSubmit}
                            loading={txState.phase === "submitting"}
                            onClick={() => void handleSubmit()}
                          >
                            Submit signed transaction
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )}

                  <TxStatus state={txState} />
                </div>
              </Card>

              {shareLinks ? (
                <Card
                  title="Share updated transaction"
                  subtitle="Pass the updated JSON envelope or #cosign= link to the next approver"
                >
                  <div className="stack-md">
                    {shareLinks.fragmentError ? (
                      <Notice tone="warning" title="Link exceeds URL length limit">
                        <p>{shareLinks.fragmentError}</p>
                      </Notice>
                    ) : null}

                    <div className="row-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void copyText(shareLinks.envelopeJson, "json")}
                      >
                        {copiedMode === "json" ? "Copied JSON envelope" : "Copy JSON envelope"}
                      </Button>

                      {fullCosignLink ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void copyText(fullCosignLink, "link")}
                        >
                          {copiedMode === "link" ? "Copied cosign link" : "Copy cosign link"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </Card>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
