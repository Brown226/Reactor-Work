import type { CommandType } from "@zcode/shared/zcode-protocol-v4";
import type { OptimisticCommandDisplay } from "@/v4/conversationProjectionStore.js";

/** Lightweight display payload for the optimistic user bubble shown before authority projection. */
export function optimisticCommandDisplay(
  type: CommandType,
  payload: Record<string, unknown>,
  submittedDraftText?: string,
): OptimisticCommandDisplay | undefined {
  const candidate =
    type === "createSession"
      ? (payload.firstInput as { text?: unknown; attachments?: unknown } | undefined)
      : type === "sendText"
        ? (payload as { text?: unknown; attachments?: unknown })
        : undefined;
  if (!candidate) return undefined;
  const rawText = typeof candidate.text === "string" ? candidate.text : submittedDraftText;
  const trimmed = rawText?.trim();
  if (!trimmed) return undefined;
  const attachmentCount = Array.isArray(candidate.attachments) ? candidate.attachments.length : 0;
  return {
    text: trimmed.length > 4_000 ? `${trimmed.slice(0, 4_000)}…` : trimmed,
    ...(attachmentCount > 0 ? { attachmentCount } : {}),
  };
}
