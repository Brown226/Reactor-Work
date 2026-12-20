import { createHash } from "node:crypto";
import type { ModelToolContract } from "@zcode/contracts";
import { canonicalJson } from "./prefix-stability.js";

export interface ToolCatalogFreezeState {
  modelKey: string;
  signature: string;
  tools: readonly ModelToolContract[];
  toolNames: readonly string[];
  notifiedSignature: string;
}

export interface ToolCatalogFreezeResult {
  state: ToolCatalogFreezeState;
  tools: ModelToolContract[];
  changed: boolean;
  added: readonly string[];
  removed: readonly string[];
  notice?: string;
}

/**
 * Keeps provider-visible tool declarations stable within a context window
 * (prompt snapshot -> compaction boundary). Mid-window registry changes are
 * reported as one trailing notice per distinct signature instead of mutating
 * the cached prefix. Per-turn disallow lists are still applied to the returned
 * tools so automation/off-peak restrictions remain enforced.
 */
export function applyToolCatalogFreeze(input: {
  previous?: ToolCatalogFreezeState;
  modelKey: string;
  fullTools: readonly ModelToolContract[];
  disallowedToolNames?: ReadonlySet<string> | null;
}): ToolCatalogFreezeResult {
  const currentNames = input.fullTools.map((tool) => tool.name);
  const signature = catalogSignature(input.fullTools);
  if (!input.previous || input.previous.modelKey !== input.modelKey) {
    const state: ToolCatalogFreezeState = {
      modelKey: input.modelKey,
      signature,
      tools: [...input.fullTools],
      toolNames: currentNames,
      notifiedSignature: signature,
    };
    return {
      state,
      tools: filterDisallowed(state.tools, input.disallowedToolNames),
      changed: false,
      added: [],
      removed: [],
    };
  }
  const frozenNames = new Set(input.previous.toolNames);
  const liveNames = new Set(currentNames);
  const added = currentNames.filter((name) => !frozenNames.has(name)).sort();
  const removed = input.previous.toolNames.filter((name) => !liveNames.has(name)).sort();
  if (
    (added.length === 0 && removed.length === 0) ||
    input.previous.notifiedSignature === signature
  ) {
    return {
      state: input.previous,
      tools: filterDisallowed(input.previous.tools, input.disallowedToolNames),
      changed: false,
      added: [],
      removed: [],
    };
  }
  const state: ToolCatalogFreezeState = { ...input.previous, notifiedSignature: signature };
  return {
    state,
    tools: filterDisallowed(state.tools, input.disallowedToolNames),
    changed: true,
    added,
    removed,
    notice: formatToolCatalogDeltaNotice(added, removed),
  };
}

export function catalogSignature(tools: readonly ModelToolContract[]): string {
  return createHash("sha256").update(canonicalJson(tools)).digest("hex").slice(0, 16);
}

function filterDisallowed(
  tools: readonly ModelToolContract[],
  disallowed: ReadonlySet<string> | null | undefined,
): ModelToolContract[] {
  if (!disallowed || disallowed.size === 0) return [...tools];
  return tools.filter((tool) => !disallowed.has(tool.name));
}

function formatToolCatalogDeltaNotice(added: readonly string[], removed: readonly string[]): string {
  const lines = [
    "Tool catalog changed while the context window is frozen for prompt-cache stability. Tool declarations stay unchanged until the next compaction or new session.",
  ];
  if (added.length > 0) {
    lines.push(
      `Newly connected tools (not callable until the next compaction or new session): ${added.join(", ")}.`,
    );
  }
  if (removed.length > 0) {
    lines.push(`Removed tools (no longer available; do not call): ${removed.join(", ")}.`);
  }
  return lines.join("\n");
}
