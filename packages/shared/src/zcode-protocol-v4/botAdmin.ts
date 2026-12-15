/**
 * BotAdmin 交互载荷：宿主把「建 Agent / 给 Agent 发消息」交给渲染进程执行。
 *
 * 为什么需要一条交互：Bot 的事实落在渲染进程（项目表 + localStorage 人格 + 本地 flags，
 * 见 `packages/ui/src/bot/adapters/botStore.ts` 的 `createBot`）。CLI 进程没有这些存储，
 * 只能把意图递过去、等渲染进程执行完把结果带回来。
 *
 * 与 permission / userInput 的区别：**不弹窗**。渲染进程收到后直接执行并回填结果，
 * 用户看到的是「Agent 建好了」这条工具结果，而不是一个确认框。
 */
import { z } from "zod";

export const BOT_ADMIN_REQUEST_KIND = "botAdmin";

/** 新建 Agent 的载荷：与界面「新建 Agent」同一组字段。 */
const botAdminCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(256),
    role: z.string().trim().min(1).max(2_000).optional(),
    instructions: z.string().trim().min(1).max(20_000).optional(),
    description: z.string().trim().min(1).max(4_000).optional(),
    model: z.string().trim().min(1).max(256).optional(),
    sectionId: z.string().trim().min(1).max(256).nullable().optional(),
  })
  .strict();

/** 给指定 Agent 递一条消息。 */
const botAdminMessageInputSchema = z
  .object({
    bot: z.string().trim().min(1).max(256),
    text: z.string().trim().min(1).max(20_000),
  })
  .strict();

export const botAdminRequestPayloadSchema = z
  .object({
    kind: z.literal(BOT_ADMIN_REQUEST_KIND),
    operation: z.enum(["create", "message"]),
    input: z.union([botAdminCreateInputSchema, botAdminMessageInputSchema]),
    toolCallId: z.string(),
  })
  .strict();

export type BotAdminRequestPayload = z.infer<typeof botAdminRequestPayloadSchema>;

/** 渲染进程执行完毕后回填的结果；失败走 `error` 而不是抛错，保证工具侧有可读原因。 */
export const botAdminResultSchema = z
  .object({
    ok: z.boolean(),
    botId: z.string().optional(),
    name: z.string().optional(),
    workDir: z.string().optional(),
    error: z.string().optional(),
  })
  .strict();

export type BotAdminResult = z.infer<typeof botAdminResultSchema>;
