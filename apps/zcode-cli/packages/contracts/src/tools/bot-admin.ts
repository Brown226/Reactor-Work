// ============================================================
// CreateBot / MessageBot - 主 Bot 管 Agent 的两个工具
// ============================================================
// 和界面「新建 Agent」是同一件事：建虚拟项目 + 写人格 + 写模型/分组/工作目录。区别只在入口：
// 这里由主 Bot 在对话里发起。落库事实在渲染进程，工具自身不写任何存储（见
// {@link import("../interfaces/bot-admin.port.js").BotAdminPort}）。

import { z } from "zod";

import { toToolJsonSchema } from "./json-schema.js";

export const CREATE_BOT_TOOL_NAME = "CreateBot";
export const MESSAGE_BOT_TOOL_NAME = "MessageBot";

/**
 * 新建 Agent。
 *
 * `name` 是唯一必填项：界面新建时也只强制名字，其余人格字段都可以留空后再补。
 * 收紧成「必须给 instructions」会让模型替用户编一段人格，比留空更糟。
 */
export const CreateBotInputSchema = z
  .object({
    name: z.string().trim().min(1).describe("Agent 名字，也就是它在侧栏里的角色名"),
    role: z.string().trim().min(1).optional().describe("角色定位，一句话"),
    instructions: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("角色说明：这个 Agent 该怎么做事、边界在哪"),
    description: z.string().trim().min(1).optional().describe("卡片上的一句话说明"),
    model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("规范形 providerId/modelId；省略则跟随宿主默认模型"),
    sectionId: z.string().trim().min(1).nullable().optional().describe("侧栏分组 id；null = 不分组"),
  })
  .strict();

export type CreateBotInput = z.infer<typeof CreateBotInputSchema>;
export const CreateBotInputJsonSchema = toToolJsonSchema(CreateBotInputSchema);

export const CreateBotOutputSchema = z
  .object({
    botId: z.string(),
    name: z.string(),
    /** 该 Agent 自己的工作目录；宿主没给就缺席。 */
    workDir: z.string().optional(),
  })
  .strict();

export type CreateBotOutput = z.infer<typeof CreateBotOutputSchema>;
export const CreateBotOutputJsonSchema = toToolJsonSchema(CreateBotOutputSchema);

/** 给指定 Agent 递一条消息。目标按名字或 id 解析。 */
export const MessageBotInputSchema = z
  .object({
    bot: z.string().trim().min(1).describe("目标 Agent 的名字或 id"),
    text: z.string().trim().min(1).describe("要递过去的话；写清要它回什么"),
  })
  .strict();

export type MessageBotInput = z.infer<typeof MessageBotInputSchema>;
export const MessageBotInputJsonSchema = toToolJsonSchema(MessageBotInputSchema);

export const MessageBotOutputSchema = z
  .object({
    botId: z.string(),
    name: z.string(),
  })
  .strict();

export type MessageBotOutput = z.infer<typeof MessageBotOutputSchema>;
export const MessageBotOutputJsonSchema = toToolJsonSchema(MessageBotOutputSchema);
