import { getDeployment, hasBundledBlueprint, resolveTreasuryProtocol, settingsRefFor } from "cardao-build-off-chain";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { useTreasuryTransaction, type TreasuryWalletProps } from "./TreasuryTransaction";

const txHash = "dc".repeat(32);
const openedTreasuryId = "ef".repeat(32);
const validUntil = Date.now() + 60_000;

function Opening(props: TreasuryWalletProps) {
  const { locked, status } = useTreasuryTransaction(props, null);
  return <>{!locked && <button>Review opening</button>}{status}</>;
}

function restored(network: "preprod" | "preview", nowMs: number, openedId = openedTreasuryId) {
  const protocol = resolveTreasuryProtocol(settingsRefFor(getDeployment("preprod")!.settings, 0));
  const record = JSON.stringify({ txHash, validUntil, openedTreasuryId: openedId });
  vi.stubGlobal("window", { sessionStorage: {
    getItem: (key: string) => key === "rally:preprod:treasury:open" ? record : null,
  } });
  return renderToStaticMarkup(<Opening protocol={protocol} nowMs={nowMs}
    providerPlan={{ kind: "koios-proxy", network, transport: "koios", endpoint: "/chain", label: "", detail: "" }}
    wallet={{ wallets: [], status: "idle", session: null, error: null, refreshWallets: vi.fn(), connect: vi.fn(),
      disconnect: vi.fn(), refreshSession: vi.fn(), clearError: vi.fn() }}
    onOpenWalletDialog={vi.fn()} onRefresh={vi.fn()} />);
}

afterEach(() => { vi.unstubAllGlobals(); });

it.skipIf(!hasBundledBlueprint())("blocks a second opening after reload and never links before confirmation", () => {
  const html = restored("preprod", validUntil - 1);
  expect(html).not.toContain("Review opening");
  expect(html).not.toContain("#/treasury/");
  expect(html).toContain("Check again");
  expect(html).toContain(`https://preprod.cardanoscan.io/transaction/${txHash}`);
  expect(html).not.toContain("Clear warning");
  expect(restored("preprod", validUntil)).toContain("Signing again could pay twice");
  const preview = restored("preview", validUntil - 1);
  expect(preview).not.toContain("cardanoscan.io");
  expect(preview).toContain("Switch to Cardano Preprod");
  expect(restored("preprod", validUntil, "../")).toContain("Review opening");
});
