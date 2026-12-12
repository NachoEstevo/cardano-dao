import { renderToStaticMarkup } from "react-dom/server";
import type { Rules } from "cardao-build-off-chain";
import { describe, expect, it } from "vitest";

import type { ProviderPlan } from "../chain/config";
import { toUtcDateTimeLocalValue } from "../chain/format";
import type { ResolvedProtocolState } from "../chain/protocol";
import {
  createDefaultDraft,
  createPracticeCampaignDraft,
  evaluateCreateDraft,
  explainProblem,
  PRACTICE_DEVELOPER_FALLBACK_ADDRESS,
} from "../components/create/createFormModel";
import type { UseWalletResult } from "../wallet/useWallet";
import { CreateCampaignView } from "./CreateCampaignView";

const PLAN: ProviderPlan = {
  kind: "koios-proxy",
  network: "preprod",
  transport: "koios",
  endpoint: "http://localhost:5173/chain",
  label: "Koios public fallback",
  detail: "Public preprod Koios API",
};

const READY_PROTOCOL: ResolvedProtocolState = {
  status: "ready",
  network: "preprod",
  source: "session",
  protocol: {
    settings: { policyId: "bb".repeat(28), tokenName: "73657474696e6773", address: "addr_test1wsettings" },
    networkId: 0,
    scriptCbor: "46010100222499",
    scriptHash: "aa".repeat(28),
    policyId: "aa".repeat(28),
    address: "addr_test1wzexample",
  },
  settingsDeployment: null,
  hashVerification: { ok: true, scriptHash: "aa".repeat(28) },
};

const EMPTY_WALLET: UseWalletResult = {
  wallets: [],
  session: null,
  status: "idle",
  error: null,
  refreshWallets: () => {},
  connect: async () => false,
  disconnect: () => {},
  refreshSession: async () => {},
  clearError: () => {},
};

const NOW_MS = Date.UTC(2026, 11, 15, 12, 0);
const DAY_MS = 24 * 60 * 60 * 1000;
const VALID_ADDR =
  "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";

const RULES: Rules = {
  open: true,
  minQuorum: 2,
  maxContributors: 50,
  fee: 200,
  feeTo: VALID_ADDR,
};

describe("CreateCampaignView and validateTerms + reserve sizing", () => {
  it("offers joint signatures only on a recognized deployment and keeps sponsor-only available", () => {
    const render = (state: ResolvedProtocolState) => renderToStaticMarkup(
      <CreateCampaignView providerPlan={PLAN} protocolState={state} protocolOverride={null}
        onApplyProtocolOverride={() => {}} wallet={EMPTY_WALLET} onOpenWalletDialog={() => {}}
        initialSettings={{ state: { rules: RULES, pending: null } }} nowMs={NOW_MS} />,
    );
    expect(render(READY_PROTOCOL)).not.toContain("Who signs the launch?");
    if (READY_PROTOCOL.status !== "ready") throw new Error("Expected a ready test protocol.");
    const options = render({ ...READY_PROTOCOL, source: "registry" });
    expect(options).toContain("Sponsor only");
    expect(options).toContain("Sponsor and developer");
    expect(options).toContain("Sponsor, developer and all approvers");
    expect(options).toContain("Each milestone still needs its own approval");
    expect(render({ ...READY_PROTOCOL, matchesPublicDeployment: true })).toContain("Who signs the launch?");
  });

  it("validates a complete campaign draft and computes worst-case reserve with safety headroom", async () => {
    const draft = {
      ...createDefaultDraft(NOW_MS, VALID_ADDR),
      title: "Community Solar Pump",
      brief: "Build, test, and document the telemetry firmware.",
      developer: VALID_ADDR,
      sponsor: VALID_ADDR,
      approvers: ["11".repeat(28), "22".repeat(28), "33".repeat(28)],
      quorum: "2",
      goal: "100",
      minimum: "5",
    };

    const result = await evaluateCreateDraft(draft, RULES, NOW_MS);
    expect(result.errors).toEqual([]);
    expect(result.terms).not.toBeNull();
    expect(result.exactReserveLovelace).not.toBeNull();
    expect(result.recommendedReserveLovelace).not.toBeNull();
    expect(result.recommendedReserveLovelace! > result.exactReserveLovelace!).toBe(true);
    expect(result.goalLovelace).toBe(1_000_000_000n);
  }, 20_000);

  it("reports validateTerms errors for byte limits, contributor cap, quorum, unit price, and deadlines", async () => {
    const base = createDefaultDraft(NOW_MS, VALID_ADDR);
    const badDraft = {
      ...base,
      title: "x".repeat(65),
      brief: "y".repeat(1_001),
      developer: VALID_ADDR,
      sponsor: VALID_ADDR,
      approvers: ["11".repeat(28), "11".repeat(28)],
      quorum: "1",
      goal: "500",
      minimum: "2",
      milestones: [
        {
          id: "m1",
          unitPriceAda: "1.5",
          deadlineUtc: toUtcDateTimeLocalValue(NOW_MS + 400 * DAY_MS),
        },
      ],
    };

    const result = await evaluateCreateDraft(badDraft, { ...RULES, open: false }, NOW_MS);
    expect(result.terms).toBeNull();
    expect(result.errors.some((e) => /closed by protocol settings/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /Title must be at most 64/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /Brief must be at most 1000/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /Approvers must be distinct/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /Quorum must be at least the protocol minimum/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /Goal cannot exceed minimum times 50/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /at least 2 ada/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /365 days/i.test(e))).toBe(true);
  }, 20_000);

  it("renders byte counters, Settings rules, and closed-protocol warning when open is false", () => {
    const html = renderToStaticMarkup(
      <CreateCampaignView
        providerPlan={PLAN}
        protocolState={READY_PROTOCOL}
        protocolOverride={null}
        onApplyProtocolOverride={() => {}}
        wallet={EMPTY_WALLET}
        onOpenWalletDialog={() => {}}
        initialSettings={{
          state: {
            rules: { ...RULES, open: false },
            pending: null,
          },
        }}
        nowMs={NOW_MS}
      />,
    );

    expect(html).toContain("Create a campaign");
    expect(html).toContain("New campaigns are currently closed");
    expect(html).toContain("0 / 64 bytes");
    expect(html).toContain("0 / 1000 bytes");
    expect(html).toContain("Fill practice campaign");
    expect(html).toContain("Reserve, back at the end");
    expect(html).toContain("980 tADA");
    expect(html).toContain("20 tADA");
    expect(html).toContain('aria-describedby="create-title-counter"');
    expect(html).toContain('aria-describedby="create-brief-hint create-brief-counter"');
    expect(html).toContain('id="create-brief-hint"');
    expect(html).toContain("<fieldset class=\"floor\">");
    expect(html).toContain('aria-label="Remove milestone 1"');
    expect(html).toContain('aria-label="Remove milestone 2"');
  });

  it("explains the problems of a draft in the words of the form", async () => {
    const approver = "11".repeat(28);
    const valid = {
      ...createDefaultDraft(NOW_MS, VALID_ADDR),
      title: "Community Solar Pump",
      brief: "Build, test, and document the telemetry firmware.",
      developer: VALID_ADDR,
      approvers: [approver],
    };
    const milestone = (days: number) => [
      { id: "m1", unitPriceAda: "3", deadlineUtc: toUtcDateTimeLocalValue(NOW_MS + days * DAY_MS) },
    ];
    const cases: readonly [Partial<typeof valid>, string][] = [
      [{ title: "" }, "Give it a name."],
      [{ title: "x".repeat(65) }, "Use a shorter name."],
      [{ brief: "" }, "Say what you will deliver."],
      [{ brief: "y".repeat(1_001) }, "Say what you will deliver in fewer words."],
      [{ developer: "" }, "Check the address of the developer."],
      [{ sponsor: "" }, "Check the address of the sponsor."],
      [{ approvers: ["22"] }, "Check the key of each approver. It has 56 letters and numbers."],
      [{ approvers: [approver, approver] }, "Add each approver only once."],
      [
        { developer: PRACTICE_DEVELOPER_FALLBACK_ADDRESS, approvers: ["de01".repeat(14)] },
        "Choose approvers other than the developer.",
      ],
      [{ goal: "0" }, "Sell at least 1 unit."],
      [{ minimum: "0" }, "The smallest purchase is 1 unit or more."],
      [{ goal: "3" }, "The smallest purchase cannot be more than the units for sale."],
      [{ fundingDeadlineUtc: "" }, "Say when funding closes."],
      [
        { fundingDeadlineUtc: toUtcDateTimeLocalValue(NOW_MS) },
        "Choose a later time to close funding.",
      ],
      [{ milestones: milestone(1) }, "Milestone 1 is due after funding closes."],
      [{ milestones: milestone(400) }, "The last milestone is due within a year."],
    ];

    const rules: Rules = { ...RULES, minQuorum: 1 };
    expect((await evaluateCreateDraft(valid, rules, NOW_MS)).errors).toEqual([]);
    for (const [change, explanation] of cases) {
      const { errors } = await evaluateCreateDraft({ ...valid, ...change }, rules, NOW_MS);
      expect(errors.map(explainProblem)).toContain(explanation);
    }
  }, 20_000);

  it("populates a valid 1-wallet 10 tADA practice campaign preset respecting Rule 1", async () => {
    const approverKeyHash = "11".repeat(28);
    const singleQuorumRules: Rules = { ...RULES, minQuorum: 1 };
    const preset = createPracticeCampaignDraft({
      nowMs: NOW_MS,
      rules: singleQuorumRules,
      sponsorAddress: VALID_ADDR,
      approverKeyHash,
    });

    expect(preset.usedFallbackDeveloper).toBe(true);
    expect(preset.draft.developer).toBe(PRACTICE_DEVELOPER_FALLBACK_ADDRESS);
    expect(preset.draft.approvers).toEqual([approverKeyHash]);
    expect(preset.draft.quorum).toBe("1");

    const evaluated = await evaluateCreateDraft(preset.draft, singleQuorumRules, NOW_MS);
    expect(evaluated.errors).toEqual([]);
    expect(evaluated.goalLovelace).toBe(10_000_000n);
    expect(evaluated.terms).not.toBeNull();

    // When a wallet exposes a distinct secondary address, prefer it over fallback.
    const withSecondary = createPracticeCampaignDraft({
      nowMs: NOW_MS,
      rules: singleQuorumRules,
      sponsorAddress: VALID_ADDR,
      approverKeyHash,
      distinctWalletAddress: "addr_test1vr0q9hszmcpduqk7qt0q9hszmcpduqk7qt0q9hszmcpduqs0v7k32",
    });
    expect(withSecondary.usedFallbackDeveloper).toBe(false);
    expect(withSecondary.draft.developer).toBe(
      "addr_test1vr0q9hszmcpduqk7qt0q9hszmcpduqk7qt0q9hszmcpduqs0v7k32",
    );
  }, 20_000);
});
