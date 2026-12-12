import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { SavedReceipts, SaveReceipt } from "./SavedReceipts";
import { readSavedReceipts, setReceiptSaved } from "./receiptStorage";

const policy = "ab".repeat(28);
const id = "01".repeat(32);
const title = "Report \u202e<viewer>";
function memory() {
  const data = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i],
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  } });
  return data;
}
afterEach(() => vi.unstubAllGlobals());

it("only bookmarks a receipt on request, scoped to one deployment and removable without a wallet", () => {
  const data = memory();
  const button = () => renderToStaticMarkup(<SaveReceipt policy={policy} id={id} title={title} />);
  const dashboard = () => renderToStaticMarkup(<SavedReceipts policy={policy} />);
  expect(button()).toContain("Save receipt");
  expect(dashboard()).toBe("");
  expect(data.size).toBe(0);
  expect(setReceiptSaved(policy, id, title)).toBe(true);
  expect(setReceiptSaved(policy, id, title)).toBe(true);
  expect(data.size).toBe(1);
  expect(button()).toContain("Remove saved receipt");
  expect(dashboard()).toContain(`href="#/campaign/${id}"`);
  expect(dashboard()).toContain("Report &lt;viewer&gt;");
  expect(dashboard()).not.toContain("\u202e");
  expect(readSavedReceipts("cd".repeat(28))).toEqual([]);
  const key = [...data.keys()][0]!;
  data.set(key.replace(id, "../../not-a-receipt"), "wrong target");
  expect(readSavedReceipts(policy)).toHaveLength(1);
  expect(setReceiptSaved(policy, id, null)).toBe(true);
  expect(dashboard()).toBe("");
  expect(data.size).toBe(1);
});

it("does not claim a save when storage is blocked, full or given a bad campaign ID", () => {
  memory();
  expect(setReceiptSaved(policy, "invalid", "Test")).toBe(false);
  expect(setReceiptSaved("invalid", id, "Test")).toBe(false);
  vi.stubGlobal("window", { localStorage: { setItem() { throw new Error("quota exceeded"); } } });
  expect(setReceiptSaved(policy, id, title)).toBe(false);
  vi.stubGlobal("window", { get localStorage() { throw new Error("disabled"); } });
  expect(readSavedReceipts(policy)).toEqual([]);
  expect(setReceiptSaved(policy, id, title)).toBe(false);
  expect(setReceiptSaved(policy, id, null)).toBe(false);
});
