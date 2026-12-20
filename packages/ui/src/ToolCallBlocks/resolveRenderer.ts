import { SessionToolCallBlock, isSessionToolName } from "@/ToolCallBlocks/session/contract.js";
// ============================================================
// 工具卡 renderer 注册表：tool identity → 具体 renderer 组件
// ============================================================
// 从 ToolCallBlocks.tsx 拆出：这张表随工具种类线性增长，和 renderContext 装配叠在一处后
// ToolCallBlocks.tsx 越过 oxlint max-lines(400)（rows.ts → toolDisplay.ts 是同一先例）。
// 本文件只做纯分流，不含 JSX、不碰 context 装配，ToolCallBlocks.tsx 单向依赖它。

import { EditToolCallBlock } from "@/ToolCallBlocks/renderers/edit.js";
import { AgentToolCallBlock } from "@/ToolCallBlocks/renderers/agent.js";
import { CreateWorkflowToolCallBlock } from "@/ToolCallBlocks/renderers/create-workflow.js";
import { EscalateToolCallBlock } from "@/ToolCallBlocks/renderers/escalate.js";
import { EvalWorkflowSnippetToolCallBlock } from "@/ToolCallBlocks/renderers/eval-workflow-snippet.js";
import { ExecuteToolCallBlock } from "@/ToolCallBlocks/renderers/execute.js";
import { FallbackToolCallBlock } from "@/ToolCallBlocks/renderers/fallback.js";
import { GetWorkflowRunToolCallBlock } from "@/ToolCallBlocks/renderers/get-workflow-run.js";
import { ListModelsToolCallBlock } from "@/ToolCallBlocks/renderers/list-models.js";
import { ListSavedWorkflowsToolCallBlock } from "@/ToolCallBlocks/renderers/list-saved-workflows.js";
import { ListWorkflowRunsToolCallBlock } from "@/ToolCallBlocks/renderers/list-workflow-runs.js";
import { ResumeWorkflowRunToolCallBlock } from "@/ToolCallBlocks/renderers/resume-workflow-run.js";
import { ResolveWorkflowQuestionToolCallBlock } from "@/ToolCallBlocks/renderers/resolve-workflow-question.js";
import { SaveWorkflowToolCallBlock } from "@/ToolCallBlocks/renderers/save-workflow.js";
import {
  isEscalateToolCall,
  isEvalWorkflowSnippetToolCall,
  isGetWorkflowRunToolCall,
  isListModelsToolCall,
  isListSavedWorkflowsToolCall,
  isListWorkflowRunsToolCall,
  isResolveWorkflowQuestionToolCall,
  isResumeWorkflowRunToolCall,
  isSaveWorkflowToolCall,
} from "@/lib/workflowToolNames.js";
import { CuaToolCallBlock, isCuaToolCall } from "@/ToolCallBlocks/renderers/cua.js";
import {
  DwgModifyToolCallBlock,
  isDwgModifyToolCall,
} from "@/ToolCallBlocks/renderers/dwg-modify.js";
import { GoalToolCallBlock } from "@/ToolCallBlocks/renderers/goal.js";
import { NodeReplToolCallBlock } from "@/ToolCallBlocks/renderers/node-repl.js";
import { RunCodeToolCallBlock } from "@/ToolCallBlocks/renderers/run-code.js";
import { McpToolCallBlock, readMcpToolPresentation } from "@/ToolCallBlocks/renderers/mcp.js";
import { PlanGuidanceToolCallBlock } from "@/ToolCallBlocks/renderers/plan-guidance.js";
import { ReadToolCallBlock } from "@/ToolCallBlocks/renderers/read.js";
import { ReadSessionContextToolCallBlock } from "@/ToolCallBlocks/renderers/read-session-context.js";
import { RespondToCoordinatorToolCallBlock } from "@/ToolCallBlocks/renderers/respond-to-coordinator.js";
import { WebFetchToolCallBlock } from "@/ToolCallBlocks/renderers/web-fetch.js";
import { SearchToolCallBlock, ToolSearchToolCallBlock } from "@/ToolCallBlocks/renderers/search.js";
import { SendMessageToolCallBlock } from "@/ToolCallBlocks/renderers/send-message.js";
import { SkillToolCallBlock } from "@/ToolCallBlocks/renderers/skill.js";
import { SubmitResultToolCallBlock } from "@/ToolCallBlocks/renderers/submit-result.js";
import { SwitchModeToolCallBlock } from "@/ToolCallBlocks/renderers/switch-mode.js";
import { TaskOutputToolCallBlock } from "@/ToolCallBlocks/renderers/task-output.js";
import { TaskStopToolCallBlock } from "@/ToolCallBlocks/renderers/task-stop.js";
import { TodoToolCallBlock } from "@/ToolCallBlocks/renderers/todo.js";
import { AskQuestionToolCallBlock } from "@/ToolCallBlocks/renderers/ask-question.js";
import { KnowledgeCheckToolCallBlock } from "@/ToolCallBlocks/renderers/knowledge-check.js";
import { KnowledgeToolCallBlock } from "@/ToolCallBlocks/renderers/knowledge.js";
import { ReportReviewIssuesToolCallBlock } from "@/ToolCallBlocks/renderers/report-review-issues.js";
import { isKnowledgeCheckToolCall, isReportReviewIssuesToolCall } from "@/lib/reviewToolNames.js";
import { isKnowledgeSearchToolCall } from "@/ToolCallBlocks/knowledgeSources.js";
import { isAnalyticsCardToolCall, isEmitUiToolCall } from "@/lib/genUiToolNames.js";
import { EmitUiTreeToolCallBlock } from "@/ToolCallBlocks/renderers/emit-ui-tree.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";

export function resolveToolCallRenderer(context: ToolCallBlockRenderContext) {
  if (isCuaToolCall(context.toolCallNode.toolCall)) {
    return CuaToolCallBlock;
  }

  const identity = resolveToolCallIdentity(context.toolCallNode.toolCall);

  // 知识板块工具同样按名先分流、排在 family 之前：`KnowledgeCheck` 不在已知工具表里
  // （identity 回 unknown → 原始 JSON 兜底卡），而它的结论是一串带原文位置的判定，
  // 必须渲染成可点击的问题条才能「点问题 → 打开正文并高亮」。
  if (isKnowledgeCheckToolCall(context.toolCallNode.toolCall)) {
    return KnowledgeCheckToolCallBlock;
  }

  // 知识库检索（`Knowledge`，与上面的标准自检是不同工具）：模型不保证把
  // citationMarkdown 写进回答，这里在工具卡片内固定渲染可点来源，
  // 保证「点一下就能看原文」不依赖模型自觉。
  if (isKnowledgeSearchToolCall(context.toolCallNode.toolCall)) {
    return KnowledgeToolCallBlock;
  }

  // 自述型审查（校对/一致性/以文审文/合同风险）的问题清单同样要能点：结论由模型给出，
  // 但字符偏移由 `ReportReviewIssues` 确定性定位，渲染与点击链路与上一条完全一致。
  if (isReportReviewIssuesToolCall(context.toolCallNode.toolCall)) {
    return ReportReviewIssuesToolCallBlock;
  }

  // DWG 改图（dwg-tools MCP 的 dwg_modify）按名认领：它要把改动的实体 handle
  // 推给正在看图的 mlightcad 查看器（定位高亮），raw JSON 兜底卡没有这个联动。
  if (isDwgModifyToolCall(context.toolCallNode.toolCall)) {
    return DwgModifyToolCallBlock;
  }

  // GenUI 消息体：结果里是声明式 UI 树，必须内联渲染而不是原始 JSON 卡。
  // 问数工具返回的 `card` 也是同一份 schema v1 树，复用同一渲染器。
  if (isEmitUiToolCall(context.toolCallNode.toolCall) || isAnalyticsCardToolCall(context.toolCallNode.toolCall)) {
    return EmitUiTreeToolCallBlock;
  }

  // 工具目录查询只复用搜索卡片；不改 search family，避免被聚合为 Explore 内容搜索。
  const toolCall = context.toolCallNode.toolCall;
  const toolName = toolCall.toolName ?? toolCall.kind;
  // Code Mode wrapper: show source, grouped child tool calls and parent result in one card.
  if (toolName === "run_code") return RunCodeToolCallBlock;
  if (isSessionToolName(toolName)) return SessionToolCallBlock;
  // 参数生成和中途停止尚未经过执行归一化，必须让 Local 名称也复用同一卡片与文案。
  if (toolName === "ToolSearch" || toolName === "LocalToolSearch") {
    return ToolSearchToolCallBlock;
  }

  // 可复用工作流的两个工具按**工具名**先分流，刻意排在 family 之前。两个理由：
  // 它们今天不在 shared 的已知工具表里（identity 回 unknown，会掉进 raw JSON 兜底卡）；
  // 而一旦将来被登记进 `workflow` family，下面那条分支的兜底会把它们渲染成 CreateWorkflow 卡。
  // 按名字先判定让两种世界都成立。
  if (isSaveWorkflowToolCall(context.toolCallNode.toolCall)) {
    return SaveWorkflowToolCallBlock;
  }
  if (isListSavedWorkflowsToolCall(context.toolCallNode.toolCall)) {
    return ListSavedWorkflowsToolCallBlock;
  }

  // 观察类工作流三工具同款按名分流、同样排在 family 之前：它们不在已知工具表里（identity
  // 回 unknown → raw JSON 兜底卡），而 workflow family 的兜底是 CreateWorkflow 卡——
  // 按名先判定让「登记前/登记后」两种世界都成立（workflowToolNames 的同款理由）。
  if (isGetWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return GetWorkflowRunToolCallBlock;
  }
  if (isListWorkflowRunsToolCall(context.toolCallNode.toolCall)) {
    return ListWorkflowRunsToolCallBlock;
  }
  if (isEvalWorkflowSnippetToolCall(context.toolCallNode.toolCall)) {
    return EvalWorkflowSnippetToolCallBlock;
  }
  // ResumeWorkflowRun 恢复入口同款按名分流（理由同上：不在已知工具表里，且 workflow family
  // 兜底是 CreateWorkflow 卡——恢复卡必须抢在 family 之前认领自己的名字）。
  if (isResumeWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return ResumeWorkflowRunToolCallBlock;
  }
  // 模型目录同款按名分流：不按名认领，
  // 兜底卡会把模型面那段以 providerId 开头的 `<models>` 文本原样摊进聊天区。
  if (isListModelsToolCall(context.toolCallNode.toolCall)) {
    return ListModelsToolCallBlock;
  }

  // 升级问答两工具同款按名分流、同样排在 family 之前：它们不在已知工具表里（identity 回
  // unknown → raw JSON 兜底卡），而 workflow family 的兜底是 CreateWorkflow 卡——按名先判定让
  // 「登记前/登记后」两种世界都成立。`escalate`（子代理提问）与 `ResolveWorkflowQuestion`
  // （主代理作答）卡面完全不同，各认自己的名字。
  if (isEscalateToolCall(context.toolCallNode.toolCall)) {
    return EscalateToolCallBlock;
  }
  if (isResolveWorkflowQuestionToolCall(context.toolCallNode.toolCall)) {
    return ResolveWorkflowQuestionToolCallBlock;
  }

  // 宿主 Node REPL 也通过 MCP 注册，因此同样带有 mcp_tool presentation。
  // 通用 MCP 分流若先执行，会吞掉代码、错误栈和 artifact 等专用交互。
  // 先按可信 tool identity 保留 Node REPL renderer，再让其余 MCP 使用通用展示。
  if (identity.family === "node-repl") {
    return NodeReplToolCallBlock;
  }
  if (readMcpToolPresentation(context)) {
    return McpToolCallBlock;
  }

  // 当前工具名已经是固定集合。继续用正则扫 kind/title 的话，
  // 会把 TodoWrite 里的 Write 当成文件写入。这里先解析固定 tool identity，再按 family 分流；
  // ZCode 历史投影的工具形态由 identity resolver 统一处理。
  switch (identity.family) {
    case "plan-guidance":
      return PlanGuidanceToolCallBlock;
    case "agent":
      return AgentToolCallBlock;
    case "todo":
      return TodoToolCallBlock;
    case "ask-user-question":
      return AskQuestionToolCallBlock;
    case "message":
      return identity.toolName === "RespondToCoordinator"
        ? RespondToCoordinatorToolCallBlock
        : SendMessageToolCallBlock;
    case "task-control":
      return identity.toolName === "TaskOutput" ? TaskOutputToolCallBlock : TaskStopToolCallBlock;
    case "skill":
      return SkillToolCallBlock;
    case "workflow":
      // family 内按工具名分派（`message` family 对 RespondToCoordinator 的同款先例）：
      // 工作流的两个工具卡面完全不同——一个是脚本/图，一个是 actor 提交的结果。
      return identity.toolName === "submit_result"
        ? SubmitResultToolCallBlock
        : CreateWorkflowToolCallBlock;
    case "session-context":
      return ReadSessionContextToolCallBlock;
    case "file-read":
      return ReadToolCallBlock;
    case "file-write":
      return EditToolCallBlock;
    case "switch-mode":
      return SwitchModeToolCallBlock;
    case "web-fetch":
      return WebFetchToolCallBlock;
    case "search":
      return SearchToolCallBlock;
    case "shell":
      return ExecuteToolCallBlock;
    case "goal":
      return GoalToolCallBlock;
    default:
      return FallbackToolCallBlock;
  }
}
