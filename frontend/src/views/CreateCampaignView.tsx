import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import type { UTxO } from "@meshsdk/core";
import type { Rules, SettingsState } from "cardao-build-off-chain";

import type { ProviderPlan } from "../chain/config";
import type { CosignShareBundle } from "../chain/cosignShare";
import {
  canShareLaunch, LaunchInputError, launchTeam, signSponsorLaunch, type LaunchMode, type SponsorReview,
} from "../chain/sponsorLaunch";
import {
  adaUnitForNetwork,
  formatAda,
  formatFeePercent,
  parseAdaToLovelace,
  parseUtcDateTimeLocal,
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
import { Avatar } from "../components/Avatar";
import { CampaignPicture, type FloorLabel } from "../components/campaign/CampaignPicture";
import { AddressText, Receipt, ReceiptRow } from "../components/campaign/Receipt";
import { ContractsNotice } from "../components/ChainState";
import { campaignLink } from "../chain/campaignLink";
import {
  computeSyncDraftMetrics,
  createDefaultDraft,
  createPracticeCampaignDraft,
  evaluateCreateDraft,
  explainProblem,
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
import { LaunchReview } from "../components/create/LaunchReview";
import { floorsForGoal, type TowerSpec } from "../components/tower/towerModel";
import {
  Button,
  CopyButton,
  Field,
  Icon,
  isTxUnsettled,
  Notice,
  txBusyLabel,
  TxStatus,
  type TxLifecycleState,
} from "../ui";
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
const RESERVE_SUMMARY = { what: "Reserve", to: "your new campaign" };
/** Shape of the building while it has no campaign ID to take one from. */
const PLAN_SEED = "quill";
const PLAN_HUE = 258;

function counterClass(used: number, max: number): string {
  return used > max ? "field__counter field__counter--over" : "field__counter";
}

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
  const {
    result,
    loading: settingsLoading,
    refreshing: settingsRefreshing,
    refresh: loadRules,
  } = useChainRead(readSettings);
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
  const [launch, setLaunch] = useState<LaunchMode>("sponsor");
  const canInvite = canShareLaunch(providerPlan, protocolState);
  const context = useMemo(() => ({ draft, launch, session: wallet.session, settings, providerPlan, protocolState }),
    [draft, launch, wallet.session, settings, providerPlan, protocolState]);
  const active = useRef<typeof context | null>(null);
  const pending = useRef(false);
  const [review, setReview] = useState<{ quote: SponsorReview; context: typeof context } | null>(null);
  const [bundle, setBundle] = useState<CosignShareBundle | null>(null);
  useLayoutEffect(() => {
    active.current = context;
    return () => { active.current = null; };
  }, [context]);
  const edit = (change: Partial<CreateFormDraft>) => setDraft((prev) => ({ ...prev, ...change }));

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

  const busyLabel = txBusyLabel(txState);
  const locked = busyLabel !== null || isTxUnsettled(txState) || review !== null;
  const created = createdCampaignId !== null && txState.phase === "confirmed";

  useEffect(() => {
    if (created) window.scrollTo(0, 0);
  }, [created]);

  const protocolClosed = usingLiveRules && !activeRules.open;
  const rulesReady =
    protocolState.status === "ready" &&
    usingLiveRules &&
    !settingsLoading &&
    !settingsRefreshing &&
    settingsError === null &&
    !protocolClosed;

  const handleFillPracticeCampaign = () => {
    const preset = createPracticeCampaignDraft({
      nowMs: nowMs ?? Date.now(),
      rules: activeRules,
      sponsorAddress: wallet.session?.address,
      approverKeyHash: wallet.session?.paymentKeyHash,
      distinctWalletAddress: wallet.session?.distinctPaymentAddress,
    });
    setDraft(preset.draft);
    setLaunch("sponsor");
    setPracticeNote(preset.note);
    setShowErrors(false);
    if (txState.phase === "failed") setTxState({ phase: "idle" });
  };

  const updateApprover = (index: number, value: string) =>
    edit({ approvers: draft.approvers.map((item, i) => (i === index ? value : item)) });

  const addApprover = () => {
    if (draft.approvers.length < MAX_APPROVERS) edit({ approvers: [...draft.approvers, ""] });
  };

  const removeApprover = (index: number) => {
    if (draft.approvers.length <= MIN_APPROVERS) return;
    const approvers = draft.approvers.filter((_, i) => i !== index);
    const quorum = Number.parseInt(draft.quorum, 10);
    edit({
      approvers,
      quorum: quorum > approvers.length ? String(approvers.length) : draft.quorum,
    });
  };

  const myKeyHash = wallet.session?.paymentKeyHash ?? null;
  const emptyApprover = draft.approvers.findIndex((hash) => hash.trim() === "");
  const canUseMyKey =
    myKeyHash !== null &&
    !draft.approvers.includes(myKeyHash) &&
    (emptyApprover >= 0 || draft.approvers.length < MAX_APPROVERS);
  const addMyKey = () => {
    if (myKeyHash === null) return;
    if (emptyApprover >= 0) updateApprover(emptyApprover, myKeyHash);
    else edit({ approvers: [...draft.approvers, myKeyHash] });
  };

  const updateMilestone = (index: number, field: "unitPriceAda" | "deadlineUtc", value: string) =>
    edit({ milestones: draft.milestones.map((m, i) => (i === index ? { ...m, [field]: value } : m)) });

  const addMilestone = () => {
    if (draft.milestones.length >= MAX_MILESTONES) return;
    const last = draft.milestones[draft.milestones.length - 1];
    const lastMs = (last && parseUtcDateTimeLocal(last.deadlineUtc)) ?? clockMs + 30 * DAY_MS;
    edit({
      milestones: [
        ...draft.milestones,
        {
          id: `m-${Date.now()}-${draft.milestones.length + 1}`,
          unitPriceAda: "2",
          deadlineUtc: toUtcDateTimeLocalValue(lastMs + 30 * DAY_MS),
        },
      ],
    });
  };

  const removeMilestone = (index: number) => {
    if (draft.milestones.length <= MIN_MILESTONES) return;
    edit({ milestones: draft.milestones.filter((_, i) => i !== index) });
  };

  function fail(err: unknown, summary = RESERVE_SUMMARY) {
    const error = err instanceof LaunchInputError ? {
      kind: "unknown" as const, title: "Check the launch", message: err.message,
      action: "Review the terms and try again.",
    } : mapChainError(err);
    setTxState({ phase: "failed", error, summary });
  }

  const signInvitation = async () => {
    if (!review || pending.current || bundle) return;
    pending.current = true;
    try {
      setTxState({ phase: "awaiting-signature", label: "Check the reserve and fee in your wallet." });
      const signed = await signSponsorLaunch(review.quote, () => review.context === active.current);
      setBundle(signed);
      const { txHash, summary } = review.quote.tx;
      setTxState({ phase: "signed", txHash, feeLovelace: summary.fee, note: "Only the exact launch has your signature." });
    } catch (error) {
      setReview(null);
      fail(error);
    } finally {
      pending.current = false;
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (locked || pending.current) return;
    pending.current = true;
    setShowErrors(true);
    try {
      await prepareCampaign();
    } catch (error) {
      fail(error);
    } finally {
      pending.current = false;
    }
  };

  const prepareCampaign = async () => {
    const latestEval = await evaluateCreateDraft(draft, activeRules, Date.now());
    if (active.current !== context) return;
    setEvaluation(latestEval);
    if (latestEval.errors.length > 0 || latestEval.terms === null) {
      return;
    }

    if (protocolState.status !== "ready" || !rulesReady) {
      return;
    }

    const session = wallet.session;
    if (!session) {
      onOpenWalletDialog();
      return;
    }
    let summary = RESERVE_SUMMARY;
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
      label: "Working out the exact reserve.",
      summary,
    });

    try {
      if (launch !== "sponsor" && !canInvite) {
        throw new LaunchInputError("Joint launches need the registered Preprod deployment or the local test ledger.");
      }
      const team = launch === "sponsor" ? null : await launchTeam(launch, latestEval.terms, session);
      const { provider, offchain, network } = await loadCampaignChain(providerPlan, session);

      const built = await offchain.buildCreateCampaignTx({
        provider,
        network,
        protocol: protocolState.protocol,
        payer: session.api,
        launchSigners: launch === "sponsor" ? undefined : launch,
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
      summary = { ...RESERVE_SUMMARY, what: `Reserve of ${reserve}` };

      const checkContext = () => {
        if (active.current !== context) throw new LaunchInputError("Your wallet or the campaign changed. Review the terms again.");
      };
      checkContext();
      if (team) {
        setReview({ context, quote: { tx: built, ...team, session, plan: providerPlan,
          magic: typeof network === "object" ? network.magic : undefined } });
        setTxState({ phase: "idle" });
        return;
      }
      await verifyWalletIdentityBeforeSign(session.api, {
        expectedNetwork: providerPlan.network,
        expectedNetworkMagic: typeof network === "object" ? network.magic : undefined,
        expectedChangeAddressHex: session.rawChangeAddressHex,
        providerPlan,
      });
      checkContext();

      setTxState({
        phase: "awaiting-signature",
        label: `Approve a reserve of ${reserve} plus a network fee of ${formatAda(built.summary.fee, { unit })} in ${session.walletName}.`,
        summary,
      });
      await built.built.sign({ signers: [session.api], partial: false });
      checkContext();

      const receipt = await submitCampaignTx({ tx: built, provider, wallet: session, summary, onProgress: setTxState });
      if (receipt.phase !== "rejected") setCreatedCampaignId(built.summary.campaignId ?? null);
      setTxState(receipt);
      if (receipt.phase === "confirmed" && receipt.walletSynced) void wallet.refreshSession();
    } catch (err) {
      fail(err, summary);
    }
  };

  const goalLovelace = syncMetrics.goalLovelace ?? 0n;
  const floors: readonly FloorLabel[] = draft.milestones.map((milestone, index) => ({
    number: index + 1,
    status: "upcoming",
    grossLovelace:
      syncMetrics.milestoneSplits.find(({ number }) => number === index + 1)?.grossLovelace ?? 0n,
    deadlineMs: parseUtcDateTimeLocal(milestone.deadlineUtc),
  }));
  const spec: TowerSpec = {
    seed: createdCampaignId ?? PLAN_SEED,
    shares: draft.milestones.map(({ unitPriceAda }) => Number(parseAdaToLovelace(unitPriceAda) ?? 0n)),
    funded: 0,
    paid: 0,
    floors: floorsForGoal(goalLovelace),
  };
  const payouts = syncMetrics.milestoneSplits.reduce(
    (sum, split) => ({
      developer: sum.developer + split.developerLovelace,
      fee: sum.fee + split.protocolFeeLovelace,
    }),
    { developer: 0n, fee: 0n },
  );
  const reserve = evaluation?.recommendedReserveLovelace ?? null;
  const problems = showErrors ? (evaluation?.errors ?? []) : [];
  const wrong = (subject: string) => problems.some((problem) => problem.startsWith(subject)) || undefined;

  if (created) {
    const url = campaignLink(createdCampaignId!, protocolState);
    return (
      <article className="container campaign" aria-labelledby="create-campaign-title">
        <CampaignPicture spec={spec} milestones={floors} unit={unit} nowMs={clockMs} />
        <div className="campaign__side">
          <header className="stack-xs">
            <p className="campaign__stage">Your campaign is live</p>
            <h1 id="create-campaign-title" className="campaign__title">
              <bdi>{draft.title}</bdi>
            </h1>
          </header>
          <p className="lede">Now share it to raise {formatAda(goalLovelace, { unit })}.</p>
          <div className="stack-sm">
            <a className="btn btn--primary btn--lg" href={`#/campaign/${createdCampaignId}`}>
              Open campaign
            </a>
            <CopyButton value={url} icon="link" label="Copy campaign link" variant="ghost" />
          </div>
          <TxStatus state={txState} plan={providerPlan} />
        </div>
      </article>
    );
  }

  return (
    <form
      className="container campaign"
      aria-labelledby="create-campaign-title"
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
    >
      <CampaignPicture spec={spec} milestones={floors} planFor={goalLovelace} unit={unit} nowMs={clockMs}>
        <p className="campaign__plan-name" aria-hidden="true">
          <bdi>{draft.title}</bdi>
        </p>
      </CampaignPicture>

      <div className="campaign__side">
        <header className="stack-xs">
          <h1 id="create-campaign-title" className="campaign__title">
            Create a campaign
          </h1>
          <p>
            <button type="button" className="link" onClick={handleFillPracticeCampaign} disabled={locked}>
              Fill practice campaign
            </button>
          </p>
          {practiceNote ? <p role="status">{practiceNote}</p> : null}
        </header>

        {protocolState.status === "loading" ? null : protocolState.status !== "ready" ? (
          <div className="stack-xs">
            <ContractsNotice protocolState={protocolState}>
              Draw your campaign now. You can create it once the contracts are deployed.
            </ContractsNotice>
            <ProtocolConfigPanel
              protocolState={protocolState}
              override={protocolOverride}
              onApplyOverride={onApplyProtocolOverride}
              providerPlan={providerPlan}
              runtimeProviderKey={runtimeProviderKey}
              onApplyProviderKey={onApplyProviderKey}
            />
          </div>
        ) : settingsError ? (
          <Notice
            tone="danger"
            title={settingsError.title}
            action={
              <Button size="sm" onClick={() => void loadRules()} loading={settingsRefreshing}>
                Retry
              </Button>
            }
          >
            {settingsError.message}
          </Notice>
        ) : protocolClosed ? (
          <Notice tone="warning" title="New campaigns are currently closed">
            The ones already running go on as planned.
          </Notice>
        ) : null}

        <fieldset className="create" disabled={locked}>
          <legend className="sr-only">Terms of the campaign</legend>

          <section className="stack-md">
            <div className="field">
              <div className="field__meta-row">
                <label className="field__label" htmlFor="create-title">
                  Name
                </label>
                <span id="create-title-counter" className={counterClass(syncMetrics.titleBytes, MAX_TITLE_BYTES)}>
                  {syncMetrics.titleBytes} / {MAX_TITLE_BYTES} bytes
                </span>
              </div>
              <input
                id="create-title"
                className="field__input"
                type="text"
                value={draft.title}
                onChange={(e) => edit({ title: e.target.value })}
                aria-describedby="create-title-counter"
                aria-invalid={
                  (showErrors && syncMetrics.titleBytes === 0) || syncMetrics.titleBytes > MAX_TITLE_BYTES
                    ? true
                    : undefined
                }
                placeholder="Block explorer widget"
              />
            </div>

            <div className="field">
              <div className="field__meta-row">
                <label className="field__label" htmlFor="create-brief">
                  What will you deliver?
                </label>
                <span id="create-brief-counter" className={counterClass(syncMetrics.briefBytes, MAX_BRIEF_BYTES)}>
                  {syncMetrics.briefBytes} / {MAX_BRIEF_BYTES} bytes
                </span>
              </div>
              <textarea
                id="create-brief"
                className="field__input field__textarea"
                rows={4}
                value={draft.brief}
                onChange={(e) => edit({ brief: e.target.value })}
                aria-describedby="create-brief-hint create-brief-counter"
                aria-invalid={
                  (showErrors && syncMetrics.briefBytes === 0) || syncMetrics.briefBytes > MAX_BRIEF_BYTES
                    ? true
                    : undefined
                }
                placeholder="Milestone 1: Publish the app. Approvers can install it and export a sample report."
              />
              <p id="create-brief-hint" className="field__hint">
                For each milestone, describe what you’ll deliver and how approvers can check it.
              </p>
            </div>
          </section>

          <section className="stack-md">
            <h2 className="section-title">Milestones</h2>
            {draft.milestones.map((milestone, index) => (
              <fieldset key={milestone.id} className="floor">
                <legend className="sr-only">Milestone {index + 1}</legend>
                <div className="floor__head">
                  <span
                    className="milestone__block"
                    data-status="upcoming"
                    style={{ "--hue": PLAN_HUE } as CSSProperties}
                    aria-hidden="true"
                  >
                    {index + 1}
                  </span>
                  <strong className="floor__amount tabular">
                    {formatAda(floors[index]?.grossLovelace ?? 0n, { unit })}
                  </strong>
                  {draft.milestones.length > MIN_MILESTONES ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--icon"
                      aria-label={`Remove milestone ${index + 1}`}
                      onClick={() => removeMilestone(index)}
                    >
                      <Icon icon="close" size={20} />
                    </button>
                  ) : null}
                </div>
                <div className="floor__fields">
                  <Field
                    label={`${unit} per unit`}
                    type="text"
                    inputMode="decimal"
                    value={milestone.unitPriceAda}
                    onChange={(e) => updateMilestone(index, "unitPriceAda", e.target.value)}
                    aria-invalid={wrong(`Milestone ${index + 1} unit price`)}
                    placeholder="2 or more"
                  />
                  <Field
                    label="Due, in UTC"
                    type="datetime-local"
                    value={milestone.deadlineUtc}
                    onChange={(e) => updateMilestone(index, "deadlineUtc", e.target.value)}
                    aria-invalid={
                      wrong(`Milestone ${index + 1} deadline`) ??
                      (index === draft.milestones.length - 1 ? wrong("Last milestone") : undefined)
                    }
                  />
                </div>
              </fieldset>
            ))}
            {draft.milestones.length < MAX_MILESTONES ? (
              <p>
                <button type="button" className="link" onClick={addMilestone}>
                  <Icon icon="plus" size={18} />
                  Add milestone
                </button>
              </p>
            ) : null}
          </section>

          <section className="stack-md">
            <h2 className="section-title">Funding</h2>
            <div className="form-grid-2">
              <Field
                label="Units for sale"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={draft.goal}
                onChange={(e) => edit({ goal: e.target.value })}
                aria-invalid={wrong("Goal")}
              />
              <Field
                label="Smallest purchase"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={draft.minimum}
                onChange={(e) => edit({ minimum: e.target.value })}
                aria-invalid={syncMetrics.exceedsContributorCap || wrong("Minimum")}
                error={
                  syncMetrics.exceedsContributorCap
                    ? `Raise it. At most ${syncMetrics.effectiveMaxContributors} people can contribute.`
                    : undefined
                }
              />
            </div>
            <Field
              label="Closes, in UTC"
              type="datetime-local"
              value={draft.fundingDeadlineUtc}
              onChange={(e) => edit({ fundingDeadlineUtc: e.target.value })}
              aria-invalid={wrong("Funding deadline")}
            />
          </section>

          <section className="stack-md">
            <h2 className="section-title">People</h2>
            <Field
              label="Developer, gets paid"
              value={draft.developer}
              onChange={(e) => edit({ developer: e.target.value })}
              aria-invalid={wrong("Developer")}
              placeholder="addr_test1..."
              spellCheck={false}
            />

            <div className="stack-sm">
              <p id="approvers-hint">
                <span className="field__label">Approvers, sign each payment.</span> Their key is on their
                dashboard.
              </p>
              {draft.approvers.map((hash, index) => (
                <div key={index} className="key-row">
                  <Avatar seed={hash.trim().toLowerCase()} size={40} />
                  <input
                    className="field__input mono"
                    aria-label={`Key of approver ${index + 1}`}
                    aria-describedby="approvers-hint"
                    value={hash}
                    onChange={(e) => updateApprover(index, e.target.value)}
                    aria-invalid={
                      wrong("Approvers") ?? (/^[0-9a-f]{56}$/i.test(hash.trim()) ? undefined : wrong("Each approver"))
                    }
                    placeholder="56 letters and numbers"
                    spellCheck={false}
                  />
                  {draft.approvers.length > MIN_APPROVERS ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--icon"
                      aria-label={`Remove approver ${index + 1}`}
                      onClick={() => removeApprover(index)}
                    >
                      <Icon icon="close" size={20} />
                    </button>
                  ) : null}
                </div>
              ))}
              <div className="row-actions">
                {draft.approvers.length < MAX_APPROVERS ? (
                  <button type="button" className="link" onClick={addApprover}>
                    <Icon icon="plus" size={18} />
                    Add approver
                  </button>
                ) : null}
                {canUseMyKey ? (
                  <button type="button" className="link" onClick={addMyKey}>
                    Use my key
                  </button>
                ) : null}
              </div>
            </div>

            {draft.approvers.length > 1 ? (
              <div className="field">
                <label className="field__label" htmlFor="create-quorum">
                  How many must sign?
                </label>
                <select
                  id="create-quorum"
                  className="field__input"
                  value={draft.quorum}
                  onChange={(e) => edit({ quorum: e.target.value })}
                  aria-invalid={wrong("Quorum")}
                >
                  {draft.approvers.map((_, index) => (
                    <option key={index} value={String(index + 1)}>
                      {index + 1} of {draft.approvers.length}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <Field
              label="Sponsor, gets the reserve back"
              value={draft.sponsor}
              onChange={(e) => edit({ sponsor: e.target.value })}
              aria-invalid={wrong("Sponsor")}
              placeholder="addr_test1..."
              hint={wallet.session?.address === draft.sponsor.trim() ? "Your wallet" : undefined}
              spellCheck={false}
            />
            {(canInvite || launch !== "sponsor") && <div className="field">
              <label className="field__label" htmlFor="launch-signers">Who signs the launch?</label>
              <select id="launch-signers" className="field__input" aria-describedby="launch-hint" value={launch}
                onChange={e => setLaunch(e.target.value as LaunchMode)}>
                <option value="sponsor">Sponsor only</option>
                <option disabled={!canInvite} value="developer">Sponsor and developer</option>
                <option disabled={!canInvite} value="team">Sponsor, developer and all approvers</option>
              </select>
              <p className="field__hint" id="launch-hint">
                {launch === "sponsor"
                  ? "This opens funding without asking the other participants to sign the terms."
                  : "The sponsor provides the reserve, fee and collateral. Share one copy in turn. Everyone must sign before funding closes or the transaction expires, whichever comes first."}
                {" "}A launch signature accepts these terms. Each milestone still needs its own approval.
              </p>
            </div>}
          </section>
        </fieldset>

        <section className="stack-md">
          <h2 className="section-title">Before you sign</h2>
          <Receipt label="Before you sign">
            <ReceiptRow label="You want to raise">{formatAda(goalLovelace, { unit })}</ReceiptRow>
            <ReceiptRow label="Developer gets">{formatAda(payouts.developer, { unit })}</ReceiptRow>
            {payouts.fee > 0n ? (
              <ReceiptRow label={`Protocol fee, ${formatFeePercent(activeRules.fee)}`}>
                {formatAda(payouts.fee, { unit })}
              </ReceiptRow>
            ) : null}
            <ReceiptRow label="Reserve, back at the end">
              {reserve === null ? "Not known yet" : formatAda(reserve, { unit })}
            </ReceiptRow>
            {protocolState.status === "ready" ? (
              <ReceiptRow label="To the contract">
                <AddressText address={protocolState.protocol.address} />
              </ReceiptRow>
            ) : null}
          </Receipt>

          {problems.length > 0 ? (
            <Notice
              tone="danger"
              title={problems.length === 1 ? "One thing to fix" : `${problems.length} things to fix`}
            >
              <ul className="problems">
                {problems.map((problem) => (
                  <li key={problem}>{explainProblem(problem)}</li>
                ))}
              </ul>
            </Notice>
          ) : null}

          {review ? (
            <LaunchReview review={review.quote} bundle={bundle} busy={busyLabel !== null}
              onSign={() => void signInvitation()}
              onDismiss={() => { setReview(null); setBundle(null); setTxState({ phase: "idle" }); }} />
          ) : wallet.session ? (
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="btn--block"
              loading={busyLabel !== null}
              disabled={locked || !rulesReady || wallet.session.isWrongNetwork}
            >
              {busyLabel ?? (protocolClosed ? "New campaigns are closed" :
                launch === "sponsor" ? "Sign and create campaign" : "Review joint launch")}
            </Button>
          ) : (
            <Button variant="primary" size="lg" className="btn--block" onClick={onOpenWalletDialog}>
              Connect wallet
            </Button>
          )}
          <p className="field__hint">Nobody can change the terms afterwards, not even you.</p>

          <TxStatus state={txState} plan={providerPlan} />
          {createdCampaignId ? (
            <a className="link" href={`#/campaign/${createdCampaignId}`}>
              Open campaign
            </a>
          ) : null}
        </section>
      </div>
    </form>
  );
}
