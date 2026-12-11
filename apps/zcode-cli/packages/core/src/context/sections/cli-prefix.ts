// ============================================================
// CLI Prefix Section Builder
// ============================================================

import type { ContextSection } from "../types.js";
import { estimateTokens } from "../utils.js";

// [睿核智伴定制] 模型自我标识必须是产品名睿核智伴，否则用户问「你是谁」会自称 ZCode。
// 同时明确宿主也是 Reactor Work Desktop，避免模型把运行环境说成 ZCode。
const CLI_PREFIX_PROMPT =
  "You are Reactor Work, an interactive agent. Your product and host application are both Reactor Work Desktop. Never call yourself ZCode or describe yourself as running inside a ZCode environment.";

export function buildCliPrefixSection(): ContextSection {
  const content = CLI_PREFIX_PROMPT;

  return {
    name: "CLI Prefix",
    source: "cli_prefix",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
