import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { UTxO } from "@meshsdk/core";
import type { Rules, SettingsState } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import {
  adaUnitForNetwork,
  formatAda,
  formatFeePercent,
  formatUtcDateTime,
  shortenAddress,
  toUtcDateTimeLocalValue,
} from "../chain/format";
import {
  fetchProtocolRules,
  loadCampaignChain,
  submitCampaignTx,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { useChainRead } from "../chain/useChainRead";
import {
  computeSyncDraftMetrics,
  createDefaultDraft,
  createPracticeCampaignDraft,
  evaluateCreateDraft,
  MAX_APPROVERS,
  MAX_BRIEF_BYTES,
  MAX_MILESTONES,
  MAX_TITLE_BYTES,
  MIN_APPROVERS,
  MIN_MILESTONES,
  PREVIEW_DEFAULT_RULES,
  type CreateDraftEvaluation,
  type CreateFormDraft,
} from "../components/create/createFormModel";
import { ProtocolConfigPanel } from "../components/ProtocolConfigPanel";
import { Badge, Button, Card, Field, Notice, TxStatus, type TxLifecycleState } from "../ui";
import { verifyWalletIdentityBeforeSign } from "../wallet/cip30";
import { mapChainError } from "../wallet/errors";
import type { UseWalletResult } from "../wallet/useWallet";

export interface CreateCampaignViewProps {
  readonly providerPlan: ProviderPlan;
  readonly protocolState: ResolvedProtocolState;
  readonly protocolOverride: SessionProtocolOverride | null;
  readonly onApplyProtocolOverride: (override: SessionProtocolOverride | null) => void;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
  readonly wallet: UseWalletResult;
  readonly onOpenWalletDialog: () => void;
  /** Optional pre-loaded Settings state for deterministic testing. */
  readonly initialSettings?: { readonly utxo?: UTxO; readonly state: SettingsState } | null;
  /** Optional clock override in POSIX ms. */
  readonly nowMs?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CREATE_SUMMARY = { what: "New campaign", to: "Cardano" };

export function CreateCampaignView({
  providerPlan,
  protocolState,
  protocolOverride,
  onApplyProtocolOverride,
  runtimeProviderKey,
  onApplyProviderKey,
  wallet,
  onOpenWalletDialog,
  initialSettings,
  nowMs,
}: CreateCampaignViewProps) {
  const unit = adaUnitForNetwork(providerPlan.network);
  const [clockMs] = useState(() => nowMs ?? Date.now());

  const readSettings = useMemo(() => {
    if (initialSettings !== undefined || protocolState.status !== "ready") return null;
    const protocol = protocolState.protocol;
    return () => fetchProtocolRules(providerPlan, protocol);
  }, [initialSettings, providerPlan, protocolState]);
  const { result, loading: settingsLoading, refresh: loadRules } = useChainRead(readSettings);
  const settings = initialSettings ?? (result?.status === "ready" ? result.data : null);
  const settingsError = result?.status === "error" ? result.error : null;

  const [draft, setDraft] = useState<CreateFormDraft>(() =>
    createDefaultDraft(clockMs, wallet.session?.address),
  );
  const [evaluation, setEvaluation] = useState<CreateDraftEvaluation | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [practiceNote, setPracticeNote] = useState<string | null>(null);
  const [txState, setTxState] = useState<TxLifecycleState>({ phase: "idle" });
  const [createdCampaignId, setCreatedCampaignId] = useState<string | null>(null);

  // Auto-fill sponsor address once when a wallet connects and sponsor is still empty.
  useEffect(() => {
    if (wallet.session?.address) {
      setDraft((prev) =>
        prev.sponsor.trim() === "" ? { ...prev, sponsor: wallet.session!.address } : prev,
      );
    }
  }, [wallet.session?.address]);

  const activeRules: Rules = settings?.state.rules ?? PREVIEW_DEFAULT_RULES;
  const usingLiveRules = settings !== null;
  const syncMetrics = useMemo(
    () => computeSyncDraftMetrics(draft, activeRules),
    [draft, activeRules],
  );

  // Debounced live validation through off-chain `validateTerms` & `minimumCampaignReserve`.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void evaluateCreateDraft(draft, activeRules, clockMs).then((result) => {
        if (!cancelled) {
          setEvaluation(result);
        }
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draft, activeRules, clockMs]);

  const isBusy =
    txState.phase === "building" ||
    txState.phase === "awaiting-signature" ||
    txState.phase === "submitting" ||
    txState.phase === "confirming";
  const submissionPending = txState.phase === "submitted" || txState.phase === "submission-uncertain";

  const protocolClosed = usingLiveRules && !activeRules.open;
  const canSubmitOnChain =
    protocolState.status === "ready" &&
    usingLiveRules &&
    !settingsLoading &&
    settingsError === null &&
    !protocolClosed &&
    evaluation !== null &&
    evaluation.errors.length === 0;

  const handleFillPracticeCampaign = () => {
    const preset = createPracticeCampaignDraft({
      nowMs: nowMs ?? Date.now(),
      rules: activeRules,
      sponsorAddress: wallet.session?.address,
      approverKeyHash: wallet.session?.paymentKeyHash,
      distinctWalletAddress: wallet.session?.distinctPaymentAddress,
    });
    setDraft(preset.draft);
    setPracticeNote(preset.note);
    setShowErrors(false);
    if (txState.phase === "failed") setTxState({ phase: "idle" });
  };

  const updateApprover = (index: number, value: string) => {
    setDraft((prev) => ({
      ...prev,
      approvers: prev.approvers.map((item, i) => (i === index ? value : item)),
    }));
  };

  const addApprover = () => {
    if (draft.approvers.length >= MAX_APPROVERS) return;
    setDraft((prev) => ({ ...prev, approvers: [...prev.approvers, ""] }));
  };

  const removeApprover = (index: number) => {
    if (draft.approvers.length <= MIN_APPROVERS) return;
    setDraft((prev) => {
      const nextApprovers = prev.approvers.filter((_, i) => i !== index);
      const currentQuorum = Number.parseInt(prev.quorum, 10);
      const clampedQuorum =
        Number.isSafeInteger(currentQuorum) && currentQuorum > nextApprovers.length
          ? String(nextApprovers.length)
          : prev.quorum;
      return { ...prev, approvers: nextApprovers, quorum: clampedQuorum };
    });
  };

  const updateMilestone = (index: number, field: "unitPriceAda" | "deadlineUtc", value: string) => {
    setDraft((prev) => ({
      ...prev,
      milestones: prev.milestones.map((m, i) => (i === index ? { ...m, [field]: value } : m)),
    }));
  };

  const addMilestone = () => {
    if (draft.milestones.length >= MAX_MILESTONES) return;
    setDraft((prev) => {
      const last = prev.milestones[prev.milestones.length - 1];
      const lastMs = last ? Date.parse(`${last.deadlineUtc}Z`) : clockMs + 30 * DAY_MS;
      const nextMs = Number.isFinite(lastMs) ? lastMs + 30 * DAY_MS : clockMs + 60 * DAY_MS;
      return {
        ...prev,
        milestones: [
          ...prev.milestones,
          {
            id: `m-${Date.now()}-${prev.milestones.length + 1}`,
            unitPriceAda: "2",
            deadlineUtc: toUtcDateTimeLocalValue(nextMs),
          },
        ],
      };
    });
  };

  const removeMilestone = (index: number) => {
    if (draft.milestones.length <= MIN_MILESTONES) return;
    setDraft((prev) => ({
      ...prev,
      milestones: prev.milestones.filter((_, i) => i !== index),
    }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (isBusy || submissionPending) return;

    const latestEval = await evaluateCreateDraft(draft, activeRules, Date.now());
    setEvaluation(latestEval);
    if (latestEval.errors.length > 0 || latestEval.terms === null) {
      return;
    }

    if (protocolState.status !== "ready" || !usingLiveRules || settingsLoading || settingsError || protocolClosed) {
      return;
    }

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    let summary = CREATE_SUMMARY;
    if (session.isWrongNetwork) {
      setTxState({ phase: "failed", error: mapChainError(new Error("NETWORK_MISMATCH")), summary });
      return;
    }
    if (session.isPureCosigner) {
      setTxState({
        phase: "failed",
        error: mapChainError(
          new Error("INSUFFICIENT_FUNDS: creating a campaign requires tADA for reserve, seed UTxO, and fee."),
        ),
        summary,
      });
      return;
    }

    setCreatedCampaignId(null);
    setTxState({
      phase: "building",
      label: "Building campaign creation transaction and computing exact reserve...",
      summary,
    });

    try {
      const { provider, offchain, network } = await loadCampaignChain(providerPlan, session);

      const built = await offchain.buildCreateCampaignTx({
        provider,
        network,
        protocol: protocolState.protocol,
        payer: session.api,
        settingsUtxo: settings?.utxo,
        referenceScriptHint: protocolState.referenceScriptHint,
        terms: {
          title: latestEval.terms.title,
          brief: latestEval.terms.brief,
          developer: latestEval.terms.developer,
          sponsor: latestEval.terms.sponsor,
          approvers: latestEval.terms.approvers,
          quorum: latestEval.terms.quorum,
          goal: latestEval.terms.goal,
          minimum: latestEval.terms.minimum,
          fundingDeadline: latestEval.terms.fundingDeadline,
          milestones: latestEval.terms.milestones,
        },
      });
      const reserve = formatAda(built.summary.recipients[0]?.lovelace ?? latestEval.terms.reserve, { unit });
      summary = { what: `New campaign reserve of ${reserve}`, to: "this campaign's contract" };

      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });

      setTxState({
        phase: "awaiting-signature",
        label: `Approve campaign creation (reserve ${reserve}) in ${session.walletName}.`,
        summary,
      });
      await built.built.sign({ signers: [session.api], partial: false });

      const receipt = await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: setTxState });
      if (receipt.phase !== "rejected") setCreatedCampaignId(built.summary.campaignId ?? null);
      setTxState(receipt);
      if (receipt.phase === "confirmed" && receipt.walletSynced) void wallet.refreshSession();
    } catch (err) {
      setTxState({ phase: "failed", error: mapChainError(err), summary });
    }
  };

  return (
    <section className="section page-section" aria-labelledby="create-campaign-title">
      <div className="container stack-lg">
        <header className="page-header">
          <div className="page-header__copy">
            <a className="page-header__back" href="#/campaigns">
              Back to live campaigns
            </a>
            <h1 id="create-campaign-title" className="page-header__title">
              Create a campaign
            </h1>
            <p className="page-header__subtitle">
              Fix the milestone schedule, deadlines, and named approvers on chain. Terms are
              immutable after creation; the sponsor reserve returns automatically when the campaign
              closes.
            </p>
          </div>
          <div className="row-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleFillPracticeCampaign}
              disabled={isBusy}
            >
              Fill practice campaign
            </Button>
            {protocolState.status === "ready" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void loadRules()}
                loading={settingsLoading}
              >
                Refresh protocol rules
              </Button>
            ) : null}
          </div>
        </header>

        {practiceNote ? (
          <Notice tone="info" title="1-wallet practice campaign loaded">
            <p>{practiceNote}</p>
          </Notice>
        ) : null}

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
          title="Protocol Settings rules"
          subtitle={
            usingLiveRules
              ? "Live on-chain Settings UTxO read as reference input at creation"
              : "Preview defaults (configure a live Settings deployment above to submit on chain)"
          }
          action={
            usingLiveRules ? (
              <Badge tone={activeRules.open ? "success" : "danger"}>
                {activeRules.open ? "Open for new campaigns" : "Closed"}
              </Badge>
            ) : (
              <Badge tone="neutral">Preview defaults</Badge>
            )
          }
        >
          <div className="stack-sm">
            {settingsError ? (
              <Notice tone="danger" title={settingsError.title}>
                <p>{settingsError.message}</p>
              </Notice>
            ) : null}
            {protocolState.status === "ready" && !settingsLoading && !settingsError && !usingLiveRules ? (
              <Notice tone="warning" title="Campaign creation needs live Settings">
                Configure a deployment with a Settings output on the active network.
              </Notice>
            ) : null}
            {protocolClosed ? (
              <Notice tone="danger" title="New campaigns are currently closed">
                Protocol Settings has open = false. Existing campaigns continue normally, but new
                campaigns cannot be created until Settings reopens.
              </Notice>
            ) : null}
            <dl className="kv-list">
              <dt>Creation open</dt>
              <dd>{activeRules.open ? "Yes" : "No (creation disabled)"}</dd>
              <dt>Minimum quorum</dt>
              <dd className="tabular">{activeRules.minQuorum} approver(s)</dd>
              <dt>Max contributors</dt>
              <dd className="tabular">
                {syncMetrics.effectiveMaxContributors} (Settings: {activeRules.maxContributors},
                validator cap: 50)
              </dd>
              <dt>Protocol fee</dt>
              <dd>
                {formatFeePercent(activeRules.fee)} on milestone payouts to{" "}
                <span className="mono" title={activeRules.feeTo}>
                  {shortenAddress(activeRules.feeTo, 14, 10)}
                </span>
              </dd>
            </dl>
          </div>
        </Card>

        <form className="detail-grid" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="stack-lg">
            <Card title="1. Campaign details">
              <div className="stack-md">
                <div className="field">
                  <div className="field__meta-row">
                    <label className="field__label" htmlFor="create-title">
                      Campaign title (required)
                    </label>
                    <span
                      id="create-title-counter"
                      className={
                        syncMetrics.titleBytes > MAX_TITLE_BYTES
                          ? "field__counter field__counter--over"
                          : "field__counter"
                      }
                    >
                      {syncMetrics.titleBytes} / {MAX_TITLE_BYTES} bytes
                    </span>
                  </div>
                  <input
                    id="create-title"
                    className="field__input"
                    type="text"
                    value={draft.title}
                    onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                    aria-describedby="create-title-hint create-title-counter"
                    aria-invalid={
                      (showErrors && syncMetrics.titleBytes === 0) ||
                      syncMetrics.titleBytes > MAX_TITLE_BYTES
                        ? true
                        : undefined
                    }
                    placeholder="Open-source Cardano block explorer widget"
                  />
                  <p id="create-title-hint" className="field__hint">
                    1 to 64 UTF-8 bytes.
                  </p>
                </div>

                <div className="field">
                  <div className="field__meta-row">
                    <label className="field__label" htmlFor="create-brief">
                      Deliverable brief and acceptance criteria (required)
                    </label>
                    <span
                      id="create-brief-counter"
                      className={
                        syncMetrics.briefBytes > MAX_BRIEF_BYTES
                          ? "field__counter field__counter--over"
                          : "field__counter"
                      }
                    >
                      {syncMetrics.briefBytes} / {MAX_BRIEF_BYTES} bytes
                    </span>
                  </div>
                  <textarea
                    id="create-brief"
                    className="field__input field__textarea"
                    rows={4}
                    value={draft.brief}
                    onChange={(e) => setDraft((prev) => ({ ...prev, brief: e.target.value }))}
                    aria-describedby="create-brief-hint create-brief-counter"
                    aria-invalid={
                      (showErrors && syncMetrics.briefBytes === 0) ||
                      syncMetrics.briefBytes > MAX_BRIEF_BYTES
                        ? true
                        : undefined
                    }
                    placeholder="Describe what will be delivered for each milestone and how approvers will verify delivery."
                  />
                  <p id="create-brief-hint" className="field__hint">
                    1 to 1,000 UTF-8 bytes stored on chain.
                  </p>
                </div>
              </div>
            </Card>

            <Card title="2. Participants and approvers">
              <div className="stack-md">
                <Field
                  label="Developer address (receives milestone payouts)"
                  value={draft.developer}
                  onChange={(e) => setDraft((prev) => ({ ...prev, developer: e.target.value }))}
                  placeholder="addr_test1..."
                  hint="Must be a Shelley key address. The developer's payment key cannot also be an approver."
                />

                <div className="stack-sm">
                  <Field
                    label="Sponsor address (signs creation and recovers reserve on close)"
                    value={draft.sponsor}
                    onChange={(e) => setDraft((prev) => ({ ...prev, sponsor: e.target.value }))}
                    placeholder="addr_test1..."
                    hint="Defaults to your connected wallet address."
                  />
                  {wallet.session?.address ? (
                    <div className="row-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, sponsor: wallet.session!.address }))
                        }
                      >
                        Use connected wallet as sponsor
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="stack-sm">
                  <div className="field__meta-row">
                    <span className="field__label">
                      Approver payment key hashes ({draft.approvers.length} of {MAX_APPROVERS})
                    </span>
                    <div className="row-actions">
                      {wallet.session?.paymentKeyHash ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            const myHash = wallet.session!.paymentKeyHash!;
                            setDraft((prev) => {
                              const emptyIdx = prev.approvers.findIndex((h) => h.trim() === "");
                              if (emptyIdx >= 0) {
                                return {
                                  ...prev,
                                  approvers: prev.approvers.map((h, i) =>
                                    i === emptyIdx ? myHash : h,
                                  ),
                                };
                              }
                              if (
                                prev.approvers.length < MAX_APPROVERS &&
                                !prev.approvers.includes(myHash)
                              ) {
                                return { ...prev, approvers: [...prev.approvers, myHash] };
                              }
                              return prev;
                            });
                          }}
                        >
                          Insert my key hash
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={draft.approvers.length >= MAX_APPROVERS}
                        onClick={addApprover}
                      >
                        Add approver
                      </Button>
                    </div>
                  </div>
                  <p className="field__hint">
                    1 to 5 distinct 28-byte (56 hex character) verification key hashes.
                  </p>

                  {draft.approvers.map((hash, idx) => (
                    <div key={`approver-${idx}`} className="row-actions">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Field
                          label={`Approver #${idx + 1} key hash`}
                          value={hash}
                          onChange={(e) => updateApprover(idx, e.target.value)}
                          placeholder="56 lowercase hex characters"
                        />
                      </div>
                      {draft.approvers.length > MIN_APPROVERS ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeApprover(idx)}
                          aria-label={`Remove approver ${idx + 1}`}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>

                <Field
                  label={`Approver quorum (${activeRules.minQuorum} to ${draft.approvers.length})`}
                  type="number"
                  inputMode="numeric"
                  min={activeRules.minQuorum}
                  max={draft.approvers.length}
                  step={1}
                  value={draft.quorum}
                  onChange={(e) => setDraft((prev) => ({ ...prev, quorum: e.target.value }))}
                  hint={`Number of approvers required to sign each milestone payment or early refund.`}
                />
              </div>
            </Card>

            <Card title="3. Funding goal and milestones">
              <div className="stack-md">
                <div className="form-grid-2">
                  <Field
                    label="Funding goal (total units)"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={draft.goal}
                    onChange={(e) => setDraft((prev) => ({ ...prev, goal: e.target.value }))}
                  />
                  <Field
                    label="Minimum units per contribution"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={draft.minimum}
                    onChange={(e) => setDraft((prev) => ({ ...prev, minimum: e.target.value }))}
                    error={
                      syncMetrics.exceedsContributorCap
                        ? `Goal (${draft.goal}) exceeds minimum (${draft.minimum}) x ${syncMetrics.effectiveMaxContributors} max contributors.`
                        : undefined
                    }
                  />
                </div>

                <p className="field__hint tabular">
                  Contributor capacity:{" "}
                  {syncMetrics.worstCaseContributors !== null
                    ? `up to ${syncMetrics.worstCaseContributors} of ${syncMetrics.effectiveMaxContributors} allowed contributors`
                    : "enter positive goal and minimum units"}
                  .
                </p>

                <Field
                  label="Funding deadline (UTC)"
                  type="datetime-local"
                  value={draft.fundingDeadlineUtc}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, fundingDeadlineUtc: e.target.value }))
                  }
                  hint="Entered and enforced in UTC. Must be after creation validity end and before Milestone 1."
                />

                <div className="stack-sm">
                  <div className="field__meta-row">
                    <span className="field__label">
                      Milestones ({draft.milestones.length} of {MAX_MILESTONES})
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={draft.milestones.length >= MAX_MILESTONES}
                      onClick={addMilestone}
                    >
                      Add milestone
                    </Button>
                  </div>
                  <p className="field__hint">
                    Each milestone must pay at least 2 {unit} per unit. Deadlines must strictly
                    increase and end within 365 days.
                  </p>

                  {draft.milestones.map((m, idx) => (
                    <fieldset key={m.id} className="fieldset-box">
                      <legend className="sr-only">Milestone {idx + 1}</legend>
                      <div className="milestone-row__top">
                        <strong aria-hidden="true">Milestone {idx + 1}</strong>
                        {draft.milestones.length > MIN_MILESTONES ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeMilestone(idx)}
                            aria-label={`Remove milestone ${idx + 1}`}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                      <div className="form-grid-2">
                        <Field
                          label={`Unit price (${unit}, min 2)`}
                          type="text"
                          inputMode="decimal"
                          value={m.unitPriceAda}
                          onChange={(e) => updateMilestone(idx, "unitPriceAda", e.target.value)}
                          placeholder="3"
                        />
                        <Field
                          label="Milestone deadline (UTC)"
                          type="datetime-local"
                          value={m.deadlineUtc}
                          onChange={(e) => updateMilestone(idx, "deadlineUtc", e.target.value)}
                        />
                      </div>
                    </fieldset>
                  ))}
                </div>
              </div>
            </Card>
          </div>

          <div className="stack-lg">
            <Card
              title="Reserve and payout preview"
              subtitle="Exact on-chain math computed before signing"
            >
              <div className="stack-md">
                <dl className="kv-list">
                  <dt>Unit price (all milestones)</dt>
                  <dd className="tabular">
                    {syncMetrics.unitPriceTotalLovelace !== null
                      ? formatAda(syncMetrics.unitPriceTotalLovelace, { unit })
                      : "Enter valid prices"}
                  </dd>
                  <dt>Total funding goal</dt>
                  <dd className="tabular">
                    {syncMetrics.goalLovelace !== null
                      ? formatAda(syncMetrics.goalLovelace, { unit })
                      : "Enter goal and prices"}
                  </dd>
                  <dt>Recommended sponsor reserve</dt>
                  <dd className="tabular">
                    {evaluation?.recommendedReserveLovelace !== null &&
                    evaluation?.recommendedReserveLovelace !== undefined
                      ? formatAda(evaluation.recommendedReserveLovelace, { unit })
                      : "Enter valid addresses and terms"}
                  </dd>
                  {evaluation?.exactReserveLovelace !== null &&
                  evaluation?.exactReserveLovelace !== undefined ? (
                    <>
                      <dt>Exact worst-case min-UTxO</dt>
                      <dd className="tabular">
                        {formatAda(evaluation.exactReserveLovelace, { unit })} (+0.5 {unit} safety
                        headroom included)
                      </dd>
                    </>
                  ) : null}
                </dl>

                <p className="field__hint">
                  The sponsor reserve covers Cardano&apos;s worst-case min-UTxO deposit across up to{" "}
                  {syncMetrics.worstCaseContributors ?? syncMetrics.effectiveMaxContributors}{" "}
                  contributors and {Math.max(0, draft.milestones.length - 1)} x 128-byte milestone
                  evidence entries. The full reserve returns to the sponsor when the campaign closes.
                </p>

                {syncMetrics.milestoneSplits.length > 0 ? (
                  <div className="preview-box">
                    <p className="card__title">Milestone payout split</p>
                    <dl className="kv-list">
                      {syncMetrics.milestoneSplits.map((m) => (
                        <div key={m.number} style={{ display: "contents" }}>
                          <dt>Milestone {m.number}</dt>
                          <dd className="tabular">
                            {formatAda(m.developerLovelace, { unit })} dev +{" "}
                            {formatAda(m.protocolFeeLovelace, { unit })} fee
                            {m.deadlineMs !== null ? (
                              <span className="text-muted">
                                {" "}
                                ({formatUtcDateTime(m.deadlineMs)})
                              </span>
                            ) : null}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ) : null}
              </div>
            </Card>

            <Card title="Validation and submit">
              <div className="stack-md">
                {evaluation && evaluation.errors.length > 0 ? (
                  <Notice
                    tone={showErrors ? "danger" : "warning"}
                    title={`${evaluation.errors.length} ${
                      evaluation.errors.length === 1 ? "item needs" : "items need"
                    } attention`}
                  >
                    <ul className="stack-xs" style={{ paddingLeft: "18px" }}>
                      {evaluation.errors.map((err) => (
                        <li key={err}>{err}</li>
                      ))}
                    </ul>
                  </Notice>
                ) : evaluation ? (
                  <Notice tone="success" title="All campaign terms pass validation">
                    Terms satisfy all creation rules in spec/campaign.md.
                  </Notice>
                ) : (
                  <Notice tone="info" title="Validating campaign terms">
                    Checking terms against protocol validation rules...
                  </Notice>
                )}

                <div className="row-actions">
                  {wallet.session ? (
                    <Button
                      type="submit"
                      variant="primary"
                      loading={isBusy}
                      disabled={
                        !canSubmitOnChain ||
                        submissionPending ||
                        wallet.session.isWrongNetwork ||
                        protocolClosed
                      }
                    >
                      {isBusy
                        ? "Building..."
                        : protocolClosed
                          ? "Protocol creation closed"
                          : protocolState.status !== "ready"
                            ? "Configure deployment to create"
                            : "Sign and create campaign"}
                    </Button>
                  ) : (
                    <Button type="button" variant="primary" onClick={onOpenWalletDialog}>
                      Connect wallet to create campaign
                    </Button>
                  )}
                </div>

                <TxStatus state={txState} plan={providerPlan} />

                {createdCampaignId ? (
                  <Notice
                    tone="success"
                    title={txState.phase === "confirmed" ? "Campaign minted on chain" : "Check campaign on chain"}
                    action={
                      <a
                        className="btn btn--primary btn--sm"
                        href={`#/campaign/${createdCampaignId}`}
                      >
                        Open campaign
                      </a>
                    }
                  >
                    Campaign ID: <span className="mono">{createdCampaignId}</span>
                  </Notice>
                ) : null}
              </div>
            </Card>
          </div>
        </form>
      </div>
    </section>
  );
}
