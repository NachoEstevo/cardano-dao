import { useState } from "react";

import { shortenAddress, shortenHash } from "../chain/format";
import {
  parseManualSettingsRef,
  parseSessionProtocolJson,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { Badge, Button, Card, Field, Notice } from "../ui";

export interface ProtocolConfigPanelProps {
  readonly protocolState: ResolvedProtocolState;
  readonly override: SessionProtocolOverride | null;
  readonly onApplyOverride: (override: SessionProtocolOverride | null) => void;
  readonly defaultExpanded?: boolean;
}

type ConfigTab = "json" | "manual";

export function ProtocolConfigPanel({
  protocolState,
  override,
  onApplyOverride,
  defaultExpanded = false,
}: ProtocolConfigPanelProps) {
  const [expanded, setExpanded] = useState(
    defaultExpanded || protocolState.status === "undeployed",
  );
  const [tab, setTab] = useState<ConfigTab>("json");
  const [jsonInput, setJsonInput] = useState("");
  const [policyId, setPolicyId] = useState("");
  const [tokenName, setTokenName] = useState("73657474696e6773");
  const [settingsAddress, setSettingsAddress] = useState("");
  const [expectedHash, setExpectedHash] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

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
        if (protocolState.hashVerification && !protocolState.hashVerification.ok) {
          return <Badge tone="danger">Script hash mismatch</Badge>;
        }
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
          >
            {expanded ? "Hide config" : "Configure"}
          </Button>
        </div>
      }
    >
      <div className="stack-md">
        {protocolState.status === "undeployed" ? (
          <Notice tone="info" title={`No public deployment recorded on ${protocolState.network}`}>
            <p>{protocolState.message}</p>
          </Notice>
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
          <>
            {protocolState.hashVerification && !protocolState.hashVerification.ok ? (
              <Notice tone="danger" title="Compiled script hash does not match recorded deployment">
                <div className="stack-sm">
                  <p>{protocolState.hashVerification.message}</p>
                  <p className="mono">
                    Expected: {protocolState.hashVerification.expectedScriptHash}
                    <br />
                    Compiled: {protocolState.hashVerification.compiledScriptHash}
                  </p>
                </div>
              </Notice>
            ) : null}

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
          </>
        ) : null}

        {expanded ? (
          <div className="protocol-editor stack-md">
            <div className="segmented-tabs" role="tablist" aria-label="Protocol configuration mode">
              <button
                type="button"
                role="tab"
                className="segmented-tab"
                aria-selected={tab === "json"}
                onClick={() => {
                  setTab("json");
                  setFormError(null);
                }}
              >
                Deployment JSON
              </button>
              <button
                type="button"
                role="tab"
                className="segmented-tab"
                aria-selected={tab === "manual"}
                onClick={() => {
                  setTab("manual");
                  setFormError(null);
                }}
              >
                Settings policy and token
              </button>
            </div>

            {tab === "json" ? (
              <div className="stack-sm">
                <Field
                  label="Settings deployment or NetworkDeployment JSON (session only)"
                  hint='Accepts { "seedUtxo": { "txHash", "outputIndex" }, "authKeyHash", "applyDelay" } or { "settings": ..., "scriptHash": ... }.'
                  error={formError ?? undefined}
                >
                  <textarea
                    id="protocol-json-input"
                    className="field__input field__textarea mono"
                    rows={5}
                    value={jsonInput}
                    onChange={(e) => setJsonInput(e.target.value)}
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
              <div className="stack-sm">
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
