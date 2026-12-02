type JsonObject = Record<string, unknown>;

const FALLBACK_REASONING_LEVELS = [
  "high",
  "medium",
  "low",
  "enabled",
  "disabled",
  "max",
] as const;

const asObject = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};

/**
 * 切换 Bot 模型时补 reasoning 档位。
 *
 * 网关推断模型（如 new-provider）在 Reactor 的 ModelSelectionView 里可能没有
 * optionSpecs，但 CLI 仍要求档位。先按已知默认档位提交；缺失时用网关的安全缺省
 * enabled 重试（见 gatewayModelConfig 的 INFERRED_REASONING_LEVELS）。
 */
export async function applyBotModelSelection(input: {
  modelSelection: unknown;
  reasoningByModel: ReadonlyMap<string, { defaultEffort?: string }>;
  setModel(model: JsonObject): Promise<unknown>;
}): Promise<void> {
  const raw = asObject(input.modelSelection);
  const options = asObject(raw.options);
  const providerId = typeof raw.providerId === "string" ? raw.providerId : "";
  const modelId = typeof raw.modelId === "string" ? raw.modelId : "";
  const defaultEffort =
    providerId && modelId
      ? input.reasoningByModel.get(`${providerId}/${modelId}`)?.defaultEffort
      : undefined;
  const selection = defaultEffort
    ? { ...raw, options: { ...options, reasoningLevel: defaultEffort } }
    : raw;
  try {
    await input.setModel(selection);
  } catch (error) {
    if (!String(error).includes("Reasoning level is required")) throw error;
    let lastError = error;
    for (const level of FALLBACK_REASONING_LEVELS) {
      try {
        await input.setModel({
          ...raw,
          options: { ...options, reasoningLevel: level },
        });
        return;
      } catch (cause) {
        lastError = cause;
        const message = String(cause);
        if (
          !message.includes("Reasoning level is required") &&
          !message.includes("is not supported")
        ) {
          throw cause;
        }
      }
    }
    throw lastError;
  }
}
