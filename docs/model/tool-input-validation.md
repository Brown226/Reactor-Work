# 模型工具入参校验

## 状态

- 阶段：已实现
- 范围：`apps/zcode-cli/packages/adapters`（入参归一化）、`apps/zcode-cli/packages/core`（executor 准入）
- 上游对齐：v4.0.0 `a4b44451` 的 `unparsed-tool-input` 能力

## 问题

模型有时发出**不是合法 JSON** 的工具入参（例如被截断、或多吐了一个引号）。原实现把解析失败
降级成空对象 `{}`：

```ts
} catch (error) {
  warnAndRecoverMalformedToolInput(error, options, { inputLength: input.length });
  return {};
}
```

后果分两种：

- **有必填参数的工具**：报「缺少参数」，模型重试，浪费一轮。
- **没有必填参数的工具**：**带着空输入直接执行**。`Bash`、`Glob`、`TaskStop` 这类工具都有
  无参或全可选调用的形态，空输入是合法 schema——于是模型写坏的 JSON 会被当成「用户要执行空命令」，
  直接产生副作用。

## 设计

用 **symbol 键**在进程内传递「这个 input 是解析失败后的占位」，不用字段、不用字符串：

```ts
const UNPARSED_TOOL_INPUT = Symbol.for("zcode.unparsedToolInput");

export function markUnparsedToolInput(raw: string): Record<string, never> {
  const marked: Record<PropertyKey, unknown> = {};
  marked[UNPARSED_TOOL_INPUT] = { preview: previewOf(raw), length: raw.length };
  return marked as Record<string, never>;
}
```

为什么是 symbol 而不是普通字段：

- `tool_use` 的 `input` 会进入 provider 历史与持久化 tool part。**字符串在部分协议下不是合法的
  tool_use input**；冷恢复时会变成 `{ value: "<字符串>" }`，与实时请求不一致。
- symbol 键**不进 JSON**。历史、持久化、model-io、协议事件看到的都是 `{}`，标记只在进程内跟着
  同一个 input 对象到达 executor，不用在每个调用映射里多传一个字段。

## 两侧责任

| 位置 | 责任 |
| --- | --- |
| `adapters/src/model/tool-input-normalization.ts` | JSON 解析失败 → `markUnparsedToolInput(input)`；`null` 与空白串仍降级为 `{}`（它们是「没给参数」，不是「写坏了」） |
| `core/src/tool/executor/validation.ts` | `createUnparsedToolInputError(toolName, modelInput)` 读标记并生成错误 |
| `core/src/tool/executor/call-runner.ts` | 在 schema 校验、`validateInput`、hook 与权限**之前**调用它 |

关键顺序约束：**必须看模型原始 input 对象**。runtime schema 解析后会得到新对象，symbol 标记就没了。

## 验收场景

1. 入参是截断的 JSON（`{"path": "/a`）→ 工具不执行，返回「无法解析为 JSON」错误，正文含前 200 码元预览。
2. 入参是 `null` → 降级为 `{}`，走正常 schema 校验（不是「无法解析」）。
3. 入参是纯空白（`"   "`）→ 与空串同处理，降级为 `{}`。修复前这两者一个报缺参、一个报无法解析。
4. 无必填参数的工具 + 非法 JSON → **不执行**（这是本修复的核心）。
5. 预览不切断代理对：末尾是高位代理时去掉它。
6. 标记不进 provider 历史与持久化：两者看到的都是 `{}`。

回归测试：

- `apps/zcode-cli/packages/adapters/tests/tool-input-normalization.test.ts`（30 项）
- `apps/zcode-cli/packages/core/tests/tool-input-normalization.test.ts`（10 项）
