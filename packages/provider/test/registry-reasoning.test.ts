import { describe, expect, it } from "vitest";

import { validateModelSelectionOptions } from "../src/registry.js";

const modelWithReasoning = (values: readonly string[]) => ({
  config: { optionSpecs: { reasoningLevel: { values } } },
});

describe("validateModelSelectionOptions", () => {
  it("accepts a model without reasoning levels when no level is selected", () => {
    expect(
      validateModelSelectionOptions(modelWithReasoning([]), {
        providerId: "new-provider",
        modelId: "deepseek-flash",
      }),
    ).toEqual({ ok: true });
  });

  it("rejects a reasoning level for a model without levels", () => {
    expect(
      validateModelSelectionOptions(modelWithReasoning([]), {
        providerId: "new-provider",
        modelId: "deepseek-flash",
        options: { reasoningLevel: "high" },
      }),
    ).toMatchObject({
      ok: false,
      code: "reasoning-level-not-supported",
      supportedLevels: [],
    });
  });

  it("keeps requiring a level for models that declare reasoning levels", () => {
    expect(
      validateModelSelectionOptions(modelWithReasoning(["low", "high"]), {
        providerId: "provider",
        modelId: "model",
      }),
    ).toMatchObject({ ok: false, code: "reasoning-level-missing" });
    expect(
      validateModelSelectionOptions(modelWithReasoning(["low", "high"]), {
        providerId: "provider",
        modelId: "model",
        options: { reasoningLevel: "high" },
      }),
    ).toEqual({ ok: true });
  });
});
