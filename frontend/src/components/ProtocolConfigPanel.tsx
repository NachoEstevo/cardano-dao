import { useId, useRef, useState, type KeyboardEvent } from "react";

import { validateProviderKey, type ProviderPlan } from "../chain/config";
import {
  parseManualSettingsRef,
  parseSessionProtocolJson,
  type ResolvedProtocolState,
  type SessionProtocolOverride,
} from "../chain/protocol";
import { Button, Field } from "../ui";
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

/** Points this tab at other contracts or another chain provider. Most people never open it. */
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
  const tabBaseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const tabs: readonly { readonly id: ConfigTab; readonly label: string }[] = [
    { id: "json", label: "Contracts" },
    { id: "manual", label: "By policy" },
    ...(onApplyProviderKey && providerPlan?.kind !== "devnet"
      ? ([{ id: "provider", label: "Provider" }] as const)
      : []),
  ];
  const openTab = (id: ConfigTab) => {
    setTab(id);
    setFormError(null);
  };

  const applyProviderKey = () => {
    const key = providerKeyInput.trim();
    const check = key ? validateProviderKey(key, protocolState.network) : ({ ok: true, key: "" } as const);
    if (!check.ok) return setFormError(check.error);
    setFormError(null);
    onApplyProviderKey?.(check.key);
    if (check.key) setExpanded(false);
  };

  const applyOverride = (parsed: ReturnType<typeof parseSessionProtocolJson>) => {
    if (!parsed.ok) return setFormError(parsed.error);
    setFormError(null);
    onApplyOverride(parsed.override);
    setExpanded(false);
  };

  const clearOverride = override ? (
    <button
      type="button"
      className="link"
      onClick={() => {
        onApplyOverride(null);
        setFormError(null);
      }}
    >
      Go back to the default
    </button>
  ) : null;

  return (
    <details className="more" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>Network settings</summary>
      <div className="more__body stack-md">
        {protocolState.status === "ready" ? (
          <dl className="kv-list">
            <dt>Contract</dt>
            <dd className="mono">{protocolState.protocol.address}</dd>
            <dt>Policy</dt>
            <dd className="mono">{protocolState.protocol.scriptHash}</dd>
            <dt>Settings policy</dt>
            <dd className="mono">{protocolState.protocol.settings.policyId}</dd>
            {providerPlan ? (
              <>
                <dt>Provider</dt>
                <dd>{providerPlan.label}</dd>
              </>
            ) : null}
          </dl>
        ) : protocolState.status === "loading" ? null : (
          <p>{protocolState.message}</p>
        )}

        <div className="filter-bar" role="tablist" aria-label="Network settings">
          {tabs.map((option, index) => (
            <button
              key={option.id}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              id={`${tabBaseId}-tab-${option.id}`}
              type="button"
              role="tab"
              className="filter"
              aria-selected={tab === option.id}
              aria-controls={`${tabBaseId}-panel`}
              tabIndex={tab === option.id ? 0 : -1}
              onClick={() => openTab(option.id)}
              onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
                const nextIndex = getNextTabIndex(e.key, index, tabs.length);
                const next = nextIndex === null ? undefined : tabs[nextIndex];
                if (nextIndex === null || !next) return;
                e.preventDefault();
                openTab(next.id);
                tabRefs.current[nextIndex]?.focus();
              }}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div
          id={`${tabBaseId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-${tab}`}
          className="stack-md"
        >
          {tab === "provider" ? (
            <>
              <Field
                label="Blockfrost or Demeter key"
                type="password"
                autoComplete="off"
                value={providerKeyInput}
                onChange={(e) => setProviderKeyInput(e.target.value)}
                placeholder="preprod... or dmtr_..."
                error={formError ?? undefined}
                hint="This tab forgets it when you close it."
              />
              <div className="row-actions">
                <Button variant="secondary" onClick={applyProviderKey}>
                  Use this key
                </Button>
                {runtimeProviderKey ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setProviderKeyInput("");
                      setFormError(null);
                      onApplyProviderKey?.("");
                    }}
                  >
                    Remove key
                  </button>
                ) : null}
              </div>
            </>
          ) : tab === "json" ? (
            <>
              <Field
                label="Deployment record"
                id="protocol-json-input"
                hint="The JSON that the deployment wrote. Only this tab uses it."
                error={formError ?? undefined}
              >
                <textarea
                  id="protocol-json-input"
                  className="field__input field__textarea mono"
                  rows={4}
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
                <Button variant="secondary" onClick={() => applyOverride(parseSessionProtocolJson(jsonInput))}>
                  Use these contracts
                </Button>
                {clearOverride}
              </div>
            </>
          ) : (
            <>
              <Field
                label="Settings policy ID"
                value={policyId}
                onChange={(e) => setPolicyId(e.target.value)}
                placeholder="56 letters and numbers"
                spellCheck={false}
              />
              <Field
                label="Settings token name"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                hint="In hexadecimal."
                spellCheck={false}
              />
              <Field
                label="Settings address"
                value={settingsAddress}
                onChange={(e) => setSettingsAddress(e.target.value)}
                placeholder="addr_test1w..."
                hint="Needed to create campaigns."
                spellCheck={false}
              />
              <Field
                label="Contract hash to check against"
                value={expectedHash}
                onChange={(e) => setExpectedHash(e.target.value)}
                placeholder="Optional"
                error={formError ?? undefined}
                spellCheck={false}
              />
              <div className="row-actions">
                <Button
                  variant="secondary"
                  onClick={() =>
                    applyOverride(
                      parseManualSettingsRef({
                        policyId,
                        tokenName,
                        address: settingsAddress,
                        expectedScriptHash: expectedHash,
                      }),
                    )
                  }
                >
                  Use these contracts
                </Button>
                {clearOverride}
              </div>
            </>
          )}
        </div>
      </div>
    </details>
  );
}
