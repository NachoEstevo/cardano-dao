import { useId, useRef, useState, type KeyboardEvent } from "react";

import { validateProviderKey, type ProviderPlan } from "../chain/config";
import { shortenAddress, shortenHash } from "../chain/format";
import {
  parseManualSettingsRef,
  parseSessionProtocolJson,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { Badge, Button, Card, Field, Notice } from "../ui";
import { getNextTabIndex } from "../ui/tabs";

export interface ProtocolConfigPanelProps {
  readonly protocolState: ResolvedProtocolState;
  readonly override: SessionProtocolOverride | null;
  readonly onApplyOverride: (override: SessionProtocolOverride | null) => void;
  readonly defaultExpanded?: boolean;
  readonly providerPlan?: ProviderPlan;
  readonly runtimeProviderKey?: string;
  readonly onApplyProviderKey?: (key: string) => void;
}

type ConfigTab = "json" | "manual" | "provider";

export function ProtocolConfigPanel({
  protocolState,
  override,
  onApplyOverride,
  defaultExpanded = false,
  providerPlan,
  runtimeProviderKey = "",
  onApplyProviderKey,
}: ProtocolConfigPanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [tab, setTab] = useState<ConfigTab>("json");
  const [jsonInput, setJsonInput] = useState("");
  const [policyId, setPolicyId] = useState("");
  const [tokenName, setTokenName] = useState("73657474696e6773");
  const [settingsAddress, setSettingsAddress] = useState("");
  const [expectedHash, setExpectedHash] = useState("");
  const [providerKeyInput, setProviderKeyInput] = useState(runtimeProviderKey);
  const [formError, setFormError] = useState<string | null>(null);
  const editorId = useId();
  const tabBaseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const canConfigureProvider = Boolean(onApplyProviderKey) && providerPlan?.kind !== "devnet";
  const tabOptions: readonly { readonly id: ConfigTab; readonly label: string }[] = canConfigureProvider
    ? [
        { id: "json", label: "Deployment JSON" },
        { id: "manual", label: "Settings policy and token" },
        { id: "provider", label: "Provider key" },
      ]
    : [
        { id: "json", label: "Deployment JSON" },
        { id: "manual", label: "Settings policy and token" },
      ];

  const handleApplyProviderKey = () => {
    if (!onApplyProviderKey) return;
    const trimmed = providerKeyInput.trim();
    if (!trimmed) {
      setFormError(null);
      onApplyProviderKey("");
      return;
    }
    const check = validateProviderKey(trimmed, protocolState.network);
    if (!check.ok) {
      setFormError(check.error);
      return;
    }
    setFormError(null);
    onApplyProviderKey(check.key);
    setExpanded(false);
  };

  const handleApplyJson = () => {
    const parsed = parseSessionProtocolJson(jsonInput);
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    setFormError(null);
    onApplyOverride(parsed.override);
    setExpanded(false);
  };

  const handleApplyManual = () => {
    const parsed = parseManualSettingsRef({
      policyId,
      tokenName,
      address: settingsAddress,
      expectedScriptHash: expectedHash,
    });
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    setFormError(null);
    onApplyOverride(parsed.override);
    setExpanded(false);
  };

  const statusBadge = (() => {
    switch (protocolState.status) {
      case "loading":
        return <Badge tone="neutral">Resolving</Badge>;
      case "undeployed":
        return <Badge tone="warning">Deployment pending</Badge>;
      case "missing-blueprint":
        return <Badge tone="warning">Blueprint missing</Badge>;
      case "error":
        return <Badge tone="danger">Config error</Badge>;
      case "ready":
        return (
          <Badge tone="success">
            {protocolState.source === "session" ? "Session override active" : "Registry verified"}
          </Badge>
        );
    }
  })();

  return (
    <Card
      title="Protocol deployment configuration"
      subtitle={`Cardano ${protocolState.network} campaign script and Settings binding`}
      action={
        <div className="row-actions">
          {statusBadge}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-controls={editorId}
          >
            {expanded ? "Hide config" : "Configure"}
          </Button>
        </div>
      }
    >
      <div className="stack-md">
        {protocolState.status === "undeployed" && !expanded ? (
          <p className="outcome-summary">{protocolState.message}</p>
        ) : null}

        {protocolState.status === "missing-blueprint" ? (
          <Notice tone="warning" title="Campaign validator missing from blueprint">
            <p>{protocolState.message}</p>
          </Notice>
        ) : null}

        {protocolState.status === "error" ? (
          <Notice tone="danger" title="Protocol configuration failed">
            <p>{protocolState.message}</p>
          </Notice>
        ) : null}

        {protocolState.status === "ready" ? (
          <dl className="kv-list">
            <dt>Campaign address</dt>
            <dd className="mono" title={protocolState.protocol.address}>
              {shortenAddress(protocolState.protocol.address, 18, 12)}
            </dd>
            <dt>Script hash / policy</dt>
            <dd className="mono" title={protocolState.protocol.scriptHash}>
              {shortenHash(protocolState.protocol.scriptHash, 14, 10)}
            </dd>
            <dt>Settings policy</dt>
            <dd className="mono" title={protocolState.protocol.settings.policyId}>
              {shortenHash(protocolState.protocol.settings.policyId, 14, 10)}
            </dd>
            <dt>Settings token</dt>
            <dd className="mono">{protocolState.protocol.settings.tokenName || "(empty)"}</dd>
          </dl>
        ) : null}

        {expanded ? (
          <div id={editorId} className="protocol-editor stack-md">
            <div className="segmented-tabs" role="tablist" aria-label="Protocol configuration mode">
              {tabOptions.map((option, index) => {
                const isSelected = tab === option.id;
                return (
                  <button
                    key={option.id}
                    ref={(el) => {
                      tabRefs.current[index] = el;
                    }}
                    id={`${tabBaseId}-tab-${option.id}`}
                    type="button"
                    role="tab"
                    className="segmented-tab"
                    aria-selected={isSelected}
                    aria-controls={`${tabBaseId}-panel-${option.id}`}
                    tabIndex={isSelected ? 0 : -1}
                    onClick={() => {
                      setTab(option.id);
                      setFormError(null);
                    }}
                    onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
                      const nextIndex = getNextTabIndex(e.key, index, tabOptions.length);
                      if (nextIndex === null) return;
                      e.preventDefault();
                      const nextOption = tabOptions[nextIndex];
                      if (!nextOption) return;
                      setTab(nextOption.id);
                      setFormError(null);
                      tabRefs.current[nextIndex]?.focus();
                    }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {tab === "provider" && canConfigureProvider ? (
              <div
                id={`${tabBaseId}-panel-provider`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-provider`}
                className="stack-sm"
              >
                <Field
                  label="Blockfrost project_id or Demeter key (session only)"
                  type="password"
                  autoComplete="off"
                  value={providerKeyInput}
                  onChange={(e) => setProviderKeyInput(e.target.value)}
                  placeholder="preprod... or dmtr_..."
                  error={formError ?? undefined}
                  hint={
                    providerPlan
                      ? `Active provider: ${providerPlan.label}. Kept in memory for this tab only and never saved to tracked files.`
                      : "Kept in memory for this tab only and never saved to tracked files."
                  }
                />
                <div className="row-actions">
                  <Button variant="primary" size="sm" onClick={handleApplyProviderKey}>
                    Use session key
                  </Button>
                  {runtimeProviderKey ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setProviderKeyInput("");
                        setFormError(null);
                        onApplyProviderKey?.("");
                      }}
                    >
                      Clear key
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : tab === "json" ? (
              <div
                id={`${tabBaseId}-panel-json`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-json`}
                className="stack-sm"
              >
                <Field
                  label="Settings deployment or NetworkDeployment JSON (session only)"
                  id="protocol-json-input"
                  hint='Accepts { "seedUtxo": { "txHash", "outputIndex" }, "authKeyHash", "applyDelay" } or { "settings": ..., "scriptHash": ... }.'
                  error={formError ?? undefined}
                >
                  <textarea
                    id="protocol-json-input"
                    className="field__input field__textarea mono"
                    rows={5}
                    value={jsonInput}
                    onChange={(e) => setJsonInput(e.target.value)}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={
                      formError
                        ? "protocol-json-input-error protocol-json-input-hint"
                        : "protocol-json-input-hint"
                    }
                    placeholder='{"settings":{"seedUtxo":{"txHash":"...","outputIndex":0},"authKeyHash":"...","applyDelay":0},"scriptHash":"..."}'
                  />
                </Field>
                <div className="row-actions">
                  <Button variant="primary" size="sm" onClick={handleApplyJson}>
                    Apply session deployment
                  </Button>
                  {override ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onApplyOverride(null);
                        setFormError(null);
                      }}
                    >
                      Clear session override
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <div
                id={`${tabBaseId}-panel-manual`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-manual`}
                className="stack-sm"
              >
                <div className="form-grid-2">
                  <Field
                    label="Settings policy ID (28-byte hex)"
                    value={policyId}
                    onChange={(e) => setPolicyId(e.target.value)}
                    placeholder="56 hex characters"
                    className="mono-field"
                  />
                  <Field
                    label="Settings token name (hex)"
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                    placeholder="73657474696e6773"
                    hint='Default "settings" in hex is 73657474696e6773.'
                  />
                </div>
                <div className="form-grid-2">
                  <Field
                    label="Settings script address (required to create campaigns)"
                    value={settingsAddress}
                    onChange={(e) => setSettingsAddress(e.target.value)}
                    placeholder="addr_test1w..."
                  />
                  <Field
                    label="Expected campaign script hash (optional check)"
                    value={expectedHash}
                    onChange={(e) => setExpectedHash(e.target.value)}
                    placeholder="56 hex characters"
                    hint="When given, checked against the compiled blueprint hash."
                  />
                </div>
                {formError ? (
                  <p className="field__error" role="alert">
                    {formError}
                  </p>
                ) : null}
                <div className="row-actions">
                  <Button variant="primary" size="sm" onClick={handleApplyManual}>
                    Apply settings reference
                  </Button>
                  {override ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        onApplyOverride(null);
                        setFormError(null);
                      }}
                    >
                      Clear session override
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
