/**
 * 用量 / 定时任务 / 诊断三组端点的实现。
 *
 * 拆成独立文件只为守住 `botStore.ts` 的单文件行数上限（oxlint `max-lines` 800），
 * 与 `unsupportedGroups.ts` 同一思路：端点按主题分租，store 只做装配。
 */
import type { DsBotRoster } from "./rosterSource.js";

/**
 * 用量快照里本视图用到的字段（@zcode/shared 的 AppUsageSnapshot 子集）。
 * Reactor 只按「日 × 模型」聚合，没有按 Bot / 按小时的分桶，见下方 usage() 的说明。
 */
export interface DsBotUsageSnapshot {
  models?: Array<{
    modelId?: string | null;
    totalTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    requestCount?: number;
  }>;
  dailyModelUsage?: Array<{
    date: string;
    models: Array<{ modelId?: string | null; totalTokens?: number }>;
  }>;
}

/** 定时任务里本视图用到的字段（@zcode/shared 的 ZCodeAutomation 子集）。 */
export interface DsBotAutomation {
  automationId: string;
  title?: string;
  prompt?: string;
  projectId?: string | null;
  cronExpr?: string;
  enabled?: boolean;
  lifecycleStatus?: string;
  recurring?: boolean;
  nextRunAt?: number;
  scheduleRule?: {
    unit: "minute" | "hourly" | "daily" | "weekly" | "monthly" | "yearly";
    interval?: number;
    hour?: number;
    minute?: number;
    anchorAt?: number;
    weekdays?: number[];
  };
}

export interface BotStatusDeps {
  workspacePath: string;
  getUsageSnapshot?(): Promise<DsBotUsageSnapshot | null>;
  listAutomations?(): Promise<DsBotAutomation[]>;
  deleteAutomation?(automationId: string): Promise<void>;
  /** 按会话读 token 用量（用量页按 Bot 拆分 owner，spec 第 7 节补全）。 */
  getTaskTokenUsage?(input: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<{ totalTokens?: number; inputTokens?: number; outputTokens?: number } | null>;
  /** 集群内新建定时任务（spec 第 7 节补全）。 */
  createAutomation?(input: Record<string, unknown>): Promise<unknown>;
}

/**
 * 把 Reactor 的定时任务映射成 DS-Bot 的定时任务行。
 *
 * 为什么需要映射：vendor 的 schedules.js 读 `{ id, sessionId, title, prompt, kind,
 * time, timeZone, weekdays, scheduledAt, status, everySeconds, expression, botId }`
 * （见 schedules.js:53-104 的 timingText / nextText / TaskRow），而 Reactor 的
 * ZCodeAutomation 用 scheduleRule 表达周期。少一个 `scheduledAt` 都会让
 * `Date.parse(undefined)` → `dayAndTime(NaN)` 在 Intl 上抛 RangeError。
 */
function toScheduleTask(automation: DsBotAutomation, fallbackBotId: string) {
  const rule = automation.scheduleRule;
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(rule?.hour ?? 0)}:${pad(rule?.minute ?? 0)}`;
  let kind = "cron";
  let everySeconds: number | undefined;
  let time: string | undefined;
  let weekdays: number[] | undefined;
  if (!automation.recurring) {
    kind = "at";
  } else if (rule?.unit === "minute") {
    kind = "every";
    everySeconds = Math.max(1, rule.interval ?? 1) * 60;
  } else if (rule?.unit === "hourly") {
    kind = "every";
    everySeconds = Math.max(1, rule.interval ?? 1) * 3600;
  } else if (rule?.unit === "daily") {
    kind = "daily";
    time = clock;
  } else if (rule?.unit === "weekly") {
    kind = "weekly";
    time = clock;
    weekdays = rule.weekdays ?? [];
  }
  const scheduledAt = new Date(
    automation.nextRunAt ?? rule?.anchorAt ?? Date.now(),
  ).toISOString();
  return {
    id: automation.automationId,
    // 删除由 store 侧按 id 处理，sessionId 只用于 vendor 的调用签名。
    sessionId: "",
    title: automation.title ?? automation.prompt ?? "",
    prompt: automation.prompt ?? "",
    kind,
    ...(time ? { time } : {}),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(weekdays ? { weekdays } : {}),
    scheduledAt,
    status:
      automation.enabled === false
        ? "paused"
        : automation.lifecycleStatus === "completed"
          ? "finished"
          : "active",
    ...(everySeconds ? { everySeconds } : {}),
    ...(automation.cronExpr ? { expression: automation.cronExpr } : {}),
    // 视图按 botId 把任务分组到 Agent 名下；自动化若绑定了项目就归该项目，否则归主 Agent。
    botId: automation.projectId ?? fallbackBotId,
  };
}

export function createStatusGroups(
  deps: BotStatusDeps,
  getRoster: () => DsBotRoster | null,
  invalidate: () => void,
) {
  return {
    async usage() {
      // DS-Bot 的用量页按「小时 × 归属 × 模型」出表（usage-page.js:333 起读 rows 的
      // HOUR/OWNER/MODEL 列；usage-data.js 的 tokensOf 求和第 4-7 列）。
      // 早期版本只有「按日 × 按模型」（AppUsageSnapshot），把所有 Agent 合成一个归属；
      // spec 第 7 节补全后：每个 Agent 有自己的会话，用 getTaskTokenUsage 按会话读 token
      // 归到该 Agent 名下，归属维度真正按 Bot 拆开（没有会话的 Agent 不出行）。
      const now = new Date().toISOString();
      const snapshot = deps.getUsageSnapshot
        ? await deps.getUsageSnapshot()
        : null;
      const roster = getRoster();
      const bots = roster?.bots ?? [];

      // 归属表：每个 Agent 一行 + 兜底「全部 Agent」。
      const owners = bots.map((bot) => ({
        key: bot.id,
        kind: "agent",
        id: bot.id,
        name: bot.name,
      }));
      const models = (snapshot?.models ?? []).map((model, index) => ({
        key: `m${index}`,
        name: model.modelId ?? "未命名模型",
        model: model.modelId ?? "",
        providerName: "",
        provider: "",
      }));
      const rows: Array<
        [string, number, number, number, number, number, number, number, number]
      > = [];

      if (!deps.getTaskTokenUsage || bots.length === 0) {
        // 无按会话用量能力：退回「按日 × 按模型」的聚合视图（归属只有全部 Agent）。
        if (!snapshot)
          return { now, rows, owners: [], models, kinds: [], scanning: false };
        const indexOf = new Map<string, number>();
        models.forEach((model, index) => {
          if (model.model) indexOf.set(model.model, index);
        });
        for (const day of snapshot.dailyModelUsage ?? []) {
          for (const item of day.models ?? []) {
            const modelIndex = item.modelId ? indexOf.get(item.modelId) : undefined;
            if (modelIndex === undefined) continue;
            rows.push([
              `${day.date} 00`, 0, modelIndex, 0,
              item.totalTokens ?? 0, 0, 0, 0, 0,
            ]);
          }
        }
        return {
          now,
          rows,
          owners: [{ key: "all", kind: "agent", id: "all", name: "全部 Agent" }],
          models,
          kinds: ["chat"],
          scanning: false,
        };
      }

      // 按 Bot 拆分：累加该 Agent **全部会话**的 token 用量。
      //
      // Bug 根因：早先只取 `bot.sessionId`（= 项目里最后一个任务）读一次用量。
      // 但一个 Agent 的历史分散在多个会话里——最后一个会话常常是刚开的、还没跑出
      // token（甚至两次调用全失败、tokens=0），而真正的大头在更早的会话里。
      // 表现为「用量页整页 0，但数据库里有几百万 token」。
      // `bot.parts` 是该项目下全部任务 id（见 rosterSource.ts 的 buildRoster），
      // 逐个累加才能覆盖完整历史。
      await Promise.all(
        bots.map(async (bot, botIndex) => {
          // 兼容旧 roster（没有 parts）：退回单会话。
          const sessionIds = (bot.parts?.length ? bot.parts : [bot.sessionId]).filter(
            (id): id is string => typeof id === "string" && id.startsWith("sess_"),
          );
          if (sessionIds.length === 0) return;
          let inputTokens = 0;
          let outputTokens = 0;
          await Promise.all(
            sessionIds.map(async (sessionId) => {
              try {
                const usage = await deps.getTaskTokenUsage?.({
                  workspacePath: deps.workspacePath,
                  sessionId,
                });
                if (!usage) return;
                inputTokens += usage.inputTokens ?? 0;
                outputTokens += usage.outputTokens ?? 0;
              } catch {
                // 单个会话的用量读取失败不影响该 Agent 的其它会话，也不影响整张表。
              }
            }),
          );
          // 全部会话都读不到用量时不产出行：owner 列表里仍保留该 Bot（显示 0），
          // 但不要用一行全 0 撑起「有数据」的假象。
          if (inputTokens === 0 && outputTokens === 0) return;
          rows.push([
            new Date().toISOString().slice(0, 13).replace("T", " "),
            botIndex,
            0,
            0,
            inputTokens,
            0,
            0,
            outputTokens,
            0,
          ]);
        }),
      );

      // 归属维度全军覆没时退回全应用聚合。
      //
      // 为什么需要这条兜底：Bot 的归属只认「项目下的任务」（rosterSource 的 parts），
      // 而用户大量用量发生在**不属于任何项目**的会话里（无项目草稿、系统任务等）。
      // 这些用量按 Bot 永远查不到，页面就会一片空白——但数据库里明明有几百万 token。
      // 与其显示「还没有用量」误导用户以为没在计费，不如退回「全部 Agent」聚合，
      // 至少让总量、走势、模型分布可见；归属维度诚实留空。
      if (rows.length === 0 && snapshot) {
        const indexOf = new Map<string, number>();
        models.forEach((model, index) => {
          if (model.model) indexOf.set(model.model, index);
        });
        for (const day of snapshot.dailyModelUsage ?? []) {
          for (const item of day.models ?? []) {
            const modelIndex = item.modelId ? indexOf.get(item.modelId) : undefined;
            if (modelIndex === undefined) continue;
            if ((item.totalTokens ?? 0) === 0) continue;
            rows.push([`${day.date} 00`, 0, modelIndex, 0, item.totalTokens ?? 0, 0, 0, 0, 0]);
          }
        }
        if (rows.length > 0) {
          return {
            now,
            rows,
            owners: [{ key: "all", kind: "agent", id: "all", name: "全部 Agent" }],
            models,
            kinds: ["chat"],
            scanning: false,
          };
        }
      }
      return {
        now,
        rows,
        owners,
        models: models.length ? models : [{ key: "m0", name: "默认", model: "" }],
        kinds: ["chat"],
        scanning: false,
      };
    },

    async schedules() {
      // vendor 读 { available, tasks }（schedules.js:194/197）。之前返回 { schedules: [] }
      // 让 view.tasks 为 undefined，页面一进就崩。定时任务在集群内只读：
      // 新建仍走侧栏「自动化」，这里可查看与删除已有任务。
      if (!deps.listAutomations) return { available: true, tasks: [] };
      const automations = await deps.listAutomations();
      const mainBotId = getRoster()?.mainBotId ?? "";
      return {
        available: true,
        tasks: automations.map((automation) =>
          toScheduleTask(automation, mainBotId),
        ),
      };
    },
    async scheduleCreate(payload: {
      target?: string;
      title?: string;
      prompt?: string;
      when?: Record<string, unknown>;
    } | null) {
      // spec 第 7 节补全：集群内直接新建定时任务。BotClusterView 注入的 createAutomation
      // 把视图的 {target,title,prompt,when} 映射到 ZCodeAutomationCreateParams。
      if (!deps.createAutomation) {
        throw Object.assign(new Error("请在侧栏「自动化」里新建定时任务"), {
          code: "bot/unsupported",
        });
      }
      const created = await deps.createAutomation({
        ...payload,
        when: payload?.when ?? {},
      });
      invalidate();
      return { ok: true, automation: created };
    },
    async scheduleDelete(payload: { id?: string; sessionId?: string } | null) {
      const automationId = payload?.id;
      if (!automationId || !deps.deleteAutomation) {
        throw Object.assign(new Error("请在侧栏「自动化」里删除定时任务"), {
          code: "bot/unsupported",
        });
      }
      await deps.deleteAutomation(automationId);
      invalidate();
      return { ok: true };
    },

    async diagnostics(payload: { client?: Record<string, unknown> } | null) {
      // vendor 的反馈页读 { markdown, entries, total, issuesUrl }（feedback.js:52-119）。
      // 早前返回 { lines: [] }，预览区永远停在「Loading…」。
      const facts = payload?.client ?? {};
      const markdown = [
        "# Agents 集群诊断",
        "",
        `- 生成时间：${new Date().toISOString()}`,
        ...Object.entries(facts).map(
          ([key, value]) => `- ${key}：${String(value)}`,
        ),
        `- 工作区：${deps.workspacePath}`,
        "",
        "模型调用错误与运行日志请到「设置 → 环境诊断」查看；这里汇总当前窗口的客户端信息。",
      ].join("\n");
      return {
        markdown,
        entries: [],
        total: 0,
        issuesUrl: "https://github.com/Brown226/Reactor-Work/issues/new",
      };
    },
    async diagnosticsLog() {
      return "Agents 集群没有独立的错误日志；模型调用错误见「设置 → 环境诊断」。\n";
    },
    async diagnosticsClear() {
      return { ok: true };
    },
  };
}
