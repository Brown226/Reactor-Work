/**
 * `Knowledge` 工具行 + 来源兜底。
 *
 * 工具本身只报告「检索到几条」，真正有价值的是**来源可点**。模型不保证把
 * citationMarkdown 写进回答，所以这里在工具卡片下方固定渲染一排来源按钮，
 * 点开走同一个引用浮层（`KnowledgeCitationLink`），展示原文并高亮被引用的片段。
 *
 * 设计取舍：来源放在工具卡片内而不是回答正文下方——工具卡片是「这次检索做了什么」
 * 的自然归属，且不会和模型自己写的引用重复堆叠。
 */
import { BookOpenIcon, SearchIcon } from "lucide-react";
import { useMemo } from "react";

import { KnowledgeCitationLink } from "@/knowledge/KnowledgeCitationLink.js";
import { FallbackToolCallBlock } from "@/ToolCallBlocks/renderers/fallback.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import { isKnowledgeSearchToolCall, readKnowledgeSources } from "@/ToolCallBlocks/knowledgeSources.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";

const KNOWLEDGE_TOOL_ICON = <SearchIcon className="size-4 shrink-0 text-foreground-subtle" />;

/** 最多展示这么多条来源，避免一次检索 20 条时把卡片撑得过长。 */
const MAX_SOURCE_ROWS = 6;

export function KnowledgeToolCallBlock(context: ToolCallBlockRenderContext) {
  const { toolCall } = context.toolCallNode;

  const sources = useMemo(
    () => readKnowledgeSources({ output: toolCall.output, raw: toolCall.raw }),
    [toolCall.output, toolCall.raw],
  );

  const isKnowledge = isKnowledgeSearchToolCall(toolCall);

  // 没有可展示来源时退回通用卡片，避免把错误态等信息吞成空白。
  // 修复原因（2026-12-03）：原先这里 return null，而调用方是 `<Renderer {...context}/>`，
  // null 会渲染成空白而不是「回退」，注释与实际行为不符。
  if (!isKnowledge || sources.length === 0) return <FallbackToolCallBlock {...context} />;

  const shown = sources.slice(0, MAX_SOURCE_ROWS);

  return (
    <div className="space-y-2">
      <ToolLayout
        toolId={toolCall.toolId}
        icon={KNOWLEDGE_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={false}
        kindLabel="知识库检索"
        primaryText={`检索到 ${sources.length} 条相关内容`}
      />
      <div className="flex flex-wrap items-center gap-1.5 pl-6">
        <span className="text-ui-xs text-foreground-subtle">来源</span>
        {shown.map((source, position) => (
          <KnowledgeCitationLink
            key={`${source.docId}:${source.chunkId}`}
            citation={source}
            index={position + 1}
          >
            {null}
          </KnowledgeCitationLink>
        ))}
        {sources.length > shown.length ? (
          <span className="inline-flex items-center gap-1 text-ui-xs text-foreground-subtle">
            <BookOpenIcon className="size-3" aria-hidden />
            +{sources.length - shown.length}
          </span>
        ) : null}
      </div>
    </div>
  );
}
