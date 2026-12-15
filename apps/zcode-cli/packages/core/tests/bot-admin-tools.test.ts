/**
 * CreateBot / MessageBot：handler 只做校验与端口转发。
 *
 * 三个分支各自钉住一条产品规则：端口缺席是能力缺口（不能静默成功）、
 * 端口成功时原样回填结果、端口抛错时翻成可读业务失败（前缀可判别）。
 */
import { describe, expect, it, vi } from "vitest";

import type { BotAdminPort } from "@zcode/contracts";

import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { ToolExecutorImpl } from "../src/tool/executor/impl.js";
import { createBotToolEntry, messageBotToolEntry } from "../src/tool/handlers/bot-admin.js";
import { ToolRegistryImpl } from "../src/tool/registry.js";

interface TestContext {
  toolCallId: string;
  sessionId: string;
  traceId: string;
  abortSignal: AbortSignal;
  emitEvent: () => Promise<void>;
  botAdminPort?: BotAdminPort;
}

function contextWith(botAdminPort: BotAdminPort | undefined): TestContext {
  return {
    toolCallId: "call-1",
    sessionId: "sess-1",
    traceId: "trace-1",
    abortSignal: AbortSignal.timeout(5_000),
    emitEvent: async () => undefined,
    botAdminPort,
  };
}

const fakePort = (overrides: Partial<BotAdminPort>): BotAdminPort => ({
  createBot: async () => ({ botId: "p1", name: "文档" }),
  messageBot: async () => ({ botId: "p1", name: "文档" }),
  ...overrides,
});

describe("CreateBot", () => {
  it("端口缺席时返回能力缺口，而不是静默成功", async () => {
    const output = await createBotToolEntry.handler(
      { name: "文档" },
      contextWith(undefined) as never,
    );
    expect(output).toMatchObject({ result: false, errorCode: 41 });
    expect(String((output as { message: string }).message)).toContain("CreateBot_unavailable");
  });

  it("端口成功时回填 botId / name / workDir", async () => {
    const output = await createBotToolEntry.handler(
      { name: "文档" },
      contextWith(
        fakePort({ createBot: async () => ({ botId: "p1", name: "文档", workDir: "/w" }) }),
      ) as never,
    );
    expect(output).toEqual({ botId: "p1", name: "文档", workDir: "/w" });
  });

  it("端口抛错时翻成可判别的业务失败", async () => {
    const output = await createBotToolEntry.handler(
      { name: "文档" },
      contextWith(
        fakePort({
          createBot: async () => {
            throw new Error("名称重复");
          },
        }),
      ) as never,
    );
    expect(output).toMatchObject({ result: false, errorCode: 42 });
    expect(String((output as { message: string }).message)).toContain("名称重复");
  });

  it("把调用上下文透传给端口（会话/工具调用 id）", async () => {
    let seen = "";
    const port = fakePort({
      createBot: async (_input, context) => {
        seen = `${context.sessionId}:${context.toolCallId}`;
        return { botId: "p1", name: "文档" };
      },
    });
    await createBotToolEntry.handler({ name: "文档" }, contextWith(port) as never);
    expect(seen).toBe("sess-1:call-1");
  });
});

describe("MessageBot", () => {
  it("端口成功时回填目标 Agent", async () => {
    const output = await messageBotToolEntry.handler(
      { bot: "文档", text: "看一下这份稿子" },
      contextWith(fakePort({})) as never,
    );
    expect(output).toEqual({ botId: "p1", name: "文档" });
  });

  it("端口抛错时以 MessageBot_failed 前缀收尾", async () => {
    const output = await messageBotToolEntry.handler(
      { bot: "不存在", text: "在吗" },
      contextWith(
        fakePort({
          messageBot: async () => {
            throw new Error("找不到 Agent：不存在");
          },
        }),
      ) as never,
    );
    expect(output).toMatchObject({ result: false, errorCode: 42 });
    expect(String((output as { message: string }).message)).toContain("MessageBot_failed");
  });
});

/**
 * 走真实执行器的接线测试。
 *
 * 上面那些用例手工构造了 ToolExecutionContext，所以它们只证明 handler 会用好端口，
 * 不证明端口**到得了** handler。这套链路上有三个可选字段的转发点
 * （runtime → 执行器 deps → 单次调用 context），漏掉任何一处都仍然能编译通过、
 * 上面六个用例也照样全绿，而线上表现是「工具在、每次调用都报能力缺席」。
 * 这条用例从 ToolExecutorOptions 进、从 ToolExecutionResult 出，专门钉住那三段接线。
 */
describe("CreateBot 接线", () => {
  function createExecutor(botAdminPort: BotAdminPort | undefined) {
    const registry = new ToolRegistryImpl();
    registry.register(createBotToolEntry);
    return new ToolExecutorImpl({
      registry,
      permissionService: new PermissionService(defaultPermissionConfig),
      permissionBroker: { requestPermission: async () => ({ decision: "allow" }) },
      sessionId: "sess-1" as never,
      emitEvent: async () => {},
      botAdminPort,
    });
  }

  const traceContext = { traceId: "trace-1", spanId: "span-1", turnId: "turn-1" } as never;

  it("端口经执行器透传后 handler 能拿到并真正调用", async () => {
    const createBot = vi.fn(async () => ({ botId: "p1", name: "文档", workDir: "/w" }));
    const executor = createExecutor({ createBot, messageBot: vi.fn() });

    const result = await executor.execute(
      { id: "call-1", name: createBotToolEntry.metadata.name, input: { name: "文档" } },
      { traceContext },
    );

    expect(createBot).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: true, output: { botId: "p1", name: "文档" } });
  });

  it("执行器没拿到端口时才报能力缺席", async () => {
    const executor = createExecutor(undefined);

    const result = await executor.execute(
      { id: "call-1", name: createBotToolEntry.metadata.name, input: { name: "文档" } },
      { traceContext },
    );

    expect(result).toMatchObject({ success: false });
    expect(JSON.stringify(result)).toContain("CreateBot_unavailable");
  });
});
