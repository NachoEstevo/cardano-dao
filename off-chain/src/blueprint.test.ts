import { describe, expect, it } from "vitest";

import { type Blueprint, findValidator, hasBundledBlueprint } from "./blueprint.js";

describe("Blueprint loader", () => {
  const sample: Blueprint = {
    validators: [
      { title: "campaign.campaign.mint", compiledCode: "aabb" },
      { title: "campaign.campaign.spend", compiledCode: "ccdd" },
    ],
  };

  it("matches validators by exact title or module-prefixed suffix", () => {
    expect(findValidator(sample, "campaign.campaign.mint")).toBe("aabb");
    expect(findValidator(sample, "campaign.spend")).toBe("ccdd");
  });

  it("throws listing available validators when a suffix is missing", () => {
    expect(() => findValidator(sample, "missing.spend")).toThrow(
      /Validator "missing\.spend" not found.*campaign\.campaign\.mint/,
    );
  });

  it("reports bundled blueprint presence without crashing", () => {
    expect(typeof hasBundledBlueprint()).toBe("boolean");
  });
});
