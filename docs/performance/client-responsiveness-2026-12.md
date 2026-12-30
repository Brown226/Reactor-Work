# 客户端首字与交互响应优化（2026-12-29）

背景：对照 Alma 客户端实测 `turn.insight` 数据，Reactor 首字慢主要不在模型本身（网关首流事件 26–41ms），
而在只读订阅被强制模型目录刷新阻塞、默认重试/空闲超时把一次网关抖动拖成数分钟，以及首屏静态依赖图拉入
重型组件（SSH 对话框、`@pierre/diffs`、Mermaid 插件）。本次只做有明确证据的四项，不改会话协议与所有权。

## 规则

1. **只读订阅不被模型目录刷新阻塞**（`zcodeAgentService.subscribeConversationV4`）：只读 `conversation_subscribe`
   不再传 `refreshRegistry: true`；仍保留 Account Config revision 读取、`providerUpdateAccountConfig` 交付与回执屏障
   （首帧解析不出错误模型），`automationTaskIndexRepo.getTaskMeta` 与账号配置同步并行。执行类入口
   （`startup_ready`/`session_create`/`session_resume`/`session_send`/`v4_command`）保持强制刷新不变。
2. **默认重试与流空闲超时收敛**：默认重试 `10 → 4` 次（共 5 次尝试，退避 2/4/8/16s，封顶 `60s → 30s`）；
   单次 SSE 流空闲超时默认 `600s → 120s`，且不再随重试次数每次 +30s 膨胀（原第 9 次重试会膨胀到 15 分钟）。
   空闲计时覆盖首个流事件到达前的等待（含内网网关排队；实测排队可超 30s，故不能取 30s），读到 chunk 即重置。
   `ZCODE_MODEL_RETRY_*` 与 `modelStream.idleTimeoutMs` 覆盖能力不变；workflow `unbounded` 与未知业务码连续上限不变。
3. **首屏懒加载**：`ChatEmptyState` 的 `SSHDialog` 改为 `React.lazy` 且首次打开才挂载；
   `code-block.tsx` 的 `CodeViewer`、`MermaidBlock`、`DiagramPreviewDialog` 改为 `React.lazy`，
   加载中就绪前用纯文本 `<pre>` / 占位兜底，非代码块/非 Mermaid 场景不拉这些 chunk。

## 未纳入（明确不做）

- 不改默认思考档位（`completeNewModelSelection` 被 16 处共用，子代理/自动化/工作流会被一并降档；
  `model-catalog-port` 与 GUI picker 的 `defaultLevel` 规则必须保持一致）。
- 流式 reasoning 保持仓库默认收起（流式展开会持续挤压工具与正文空间）。
- `SessionDataLayer` keep-warm 上限与快照缓存策略保持现状（现有 `getCachedSnapshot` + `acquire` 已实现缓存先显后校准，
  `history-conversation-open` 验收用例约定翻页扩大的窗口不进缓存）。
- `gitCliRepo.getStatus` 保持现有在途请求合并（`statusRequests`），不叠加 TTL 结果缓存/last-good（避免写后陈旧读与重复状态层）。

## 验收

- `apps/zcode-cli/packages/adapters`：`runner.test.ts`、`retry-budget.test.ts`、`runner-retry.test.ts`、
  `runner-empty-delta-retry.test.ts`、`offpeak-retry.test.ts`、`config.test.ts` 通过。
- `tsc` 受影响包通过；改动 React 文件通过 oxlint 与 hooks 专项扫描；`architecture:check --changed` 0 新增违规。
- 浏览器验收 `packages/ui/test/browser/manual-review/pending/history-conversation-open.test.mjs` 保持通过。
