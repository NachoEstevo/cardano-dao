import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { ChainProblem, ContractsNotice } from "./ChainState";

it("offers an explicit, cancellable reload when the contracts module cannot be fetched", () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const reload = vi.fn();
  vi.stubGlobal("window", { confirm, location: { reload } });
  try {
    const notice = ContractsNotice({
      protocolState: {
        status: "error", network: "preprod",
        message: "Failed to fetch dynamically imported module: https://example.test/assets/old.js",
      },
      children: null,
    });
    const html = renderToStaticMarkup(notice);
    expect(html).toContain("Reload page");
    expect(html).toContain("unsaved");
    expect(html).not.toContain("old.js");
    expect(confirm).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    const click = notice?.props.action.props.onClick;
    click();
    expect(reload).not.toHaveBeenCalled();
    click();
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps deployment verification errors visible without suggesting a reload", () => {
  const message = "Campaign script hash mismatch.";
  const html = renderToStaticMarkup(
    <ChainProblem protocolState={{ status: "error", network: "preprod", message }} error={null} onRetry={vi.fn()} />,
  );
  expect(html).toContain(message);
  expect(html).not.toContain("Reload page");
});
