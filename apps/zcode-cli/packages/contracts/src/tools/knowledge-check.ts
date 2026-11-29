/**
 * KnowledgeCheck —— 知识板块的**执行期只读**工具契约（文件审查板块，docs/未完成/未完成-审查板块-方案-v1.md §4.4）。
 *
 * 一个工具三个模式，因为三个子域的数据来源与缓存完全同源（都落在端侧知识缓存目录），
 * 分成三个工具只会把同一套「读缓存 + 版本判定」重复三遍：
 *
 *  - `standards`：把文档里引用的标准编号拿到**本地标准库索引**里做确定性比对（零 LLM），
 *    判出「已废止 / 引用未注年代号 / 编号不存在 / 未收录」，并给出库中现行版本。
 *  - `terminology`：把候选词拿到**术语白名单**里过滤（命中即丢弃）——校对型审查防专业词误报。
 *  - `rules`：取**规范库**（条文/审点）条目，供 agent 逐条核对（以库审文）。
 *
 * 为什么是「读本地缓存」而不是工具自己去请求服务端：端侧缓存由主仓的同步服务写入用户数据目录，
 * 工具只读文件 —— 审查不依赖网络可达，令牌也不随缓存落到 Agent 进程。
 *
 * 边界如实说明：令牌本体经凭据存储加密后落盘。桌面端（Electron）写入的是
 * safeStorage（OS 钥匙串）密文（`enc:v2:`），解密能力只存在于持有钥匙串的桌面
 * 进程——Agent 进程侧没有 safeStorage 实现，代码层面解不开 v2（读取显式报错），
 * 「Agent 进程拿不到令牌」在桌面场景是强制边界而不仅是约定。非 Electron 场景
 * （纯 CLI / web）没有钥匙串能力，仍是环境推导钥（`enc:v1:`）的既定降级；Agent
 * 进程保留 v1 同源推导实现（`adapters/src/auth/credential-cipher.ts`），仅用于
 * 迁移期读取存量 v1 凭据。
 */
import { z } from "zod";

import { toToolJsonSchema } from "./json-schema.js";

export const KNOWLEDGE_CHECK_TOOL_NAME = "KnowledgeCheck";

/** 三个知识子域。名字与 repo 里的目录一致（standards / terminology / rule-libraries）。 */
export const KNOWLEDGE_CHECK_ACTIONS = ["standards", "terminology", "rules"] as const;

export const KnowledgeCheckInputSchema = z
  .object({
    action: z
      .enum(KNOWLEDGE_CHECK_ACTIONS)
      .describe(
        "standards=标准引用自检（需 text）；terminology=术语白名单过滤（需 candidates）；rules=读规范库条文/审点",
      ),
    text: z
      .string()
      .optional()
      .describe(
        "action=standards 时的待检正文（已提取的纯文本）。工具会按字符偏移回报每条问题的位置，并把这份文本快照落盘供预览高亮。",
      ),
    textFile: z
      .string()
      .optional()
      .describe(
        "action=standards 时的大正文替代方案：已提取纯文本文件的绝对路径。工具读取该文件做匹配，并直接以它为「点击问题 → 原文高亮」的目标，**不再复制一份快照**；偏移相对该文件（多处引用/长文档用它，避免 text 复制全文）。",
      ),
    sourcePath: z
      .string()
      .optional()
      .describe("可选：正文来源文件的绝对路径，仅用于问题条回显与报告标注"),
    candidates: z
      .array(z.string())
      .optional()
      .describe("action=terminology 时待过滤的候选词（例如校对报出的疑似错词）"),
    libraryId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("action=rules 时指定规范库 id；缺省返回所有已发布库的条目概要"),
    limit: z
      .number()
      .int()
      .positive()
      .max(500)
      .optional()
      .describe("action=rules 时最多返回条目数，缺省 100"),
  })
  .strict();

export type KnowledgeCheckInput = z.infer<typeof KnowledgeCheckInputSchema>;

export const KnowledgeCheckInputJsonSchema = toToolJsonSchema(KnowledgeCheckInputSchema);

/** 缓存文件的版本信息：`maxUpdatedAt` 来自服务端，用于判断端侧缓存是否需要重拉。 */
export interface KnowledgeCacheStamp {
  /** 服务端下发的 maxUpdatedAt（ISO）；拿不到时为 null（老服务端/空库） */
  maxUpdatedAt: string | null;
  /** 端侧写入缓存的时间（ISO） */
  fetchedAt: string;
  /** 条目数 */
  count: number;
}

/** 标准引用问题的一条判定。 */
export interface KnowledgeStandardIssue {
  /** 问题类别：废止引用 / 未注年代号 / 编号或年代号不存在 / 库未覆盖该体系 / 未收录 / 通过 */
  code:
    | "abolished"
    | "no_year"
    | "no_version"
    | "not_in_library"
    | "family_not_collected"
    | "missing"
    | "upcoming"
    | "ok";
  severity: "error" | "warning" | "info" | "none";
  /** 文档里原文怎么写的（保留原始大小写与空白口径） */
  quoted: string;
  /** 归一化后的编号，便于复核比对过程 */
  normalized: string;
  /** 行号（1 起）与字符偏移（相对传入的 text），供「点击问题 → 原文高亮」 */
  line: number;
  startOffset: number;
  endOffset: number;
  /** 命中的库记录（未收录时为 null） */
  libraryNo: string | null;
  libraryName: string | null;
  libraryStatus: "current" | "upcoming" | "abolished" | "unknown" | null;
  /** 库中建议改引的现行版本（废止引用时给出） */
  suggestion: string | null;
  message: string;
}

export interface KnowledgeRuleItem {
  libraryId: number;
  libraryName: string;
  ruleCode: string | null;
  ruleName: string | null;
  category: string | null;
  clauseText: string | null;
  checkPrompt: string | null;
  severity: "error" | "warning" | "info";
  mandatory: "mandatory" | "guidance";
  sourceLocation: string | null;
}

export interface KnowledgeCheckOutput {
  action: (typeof KNOWLEDGE_CHECK_ACTIONS)[number];
  /** 端侧缓存状态：stale=true 表示缓存缺失或读取失败，结论不可当真 */
  stale: boolean;
  /** 缓存目录的绝对路径（便于排查与人工复核） */
  cacheDir: string;
  /** 各子域缓存的版本信息 */
  stamp: KnowledgeCacheStamp | null;
  /** standards 模式：问题条（含通过项，便于统计覆盖） */
  issues: KnowledgeStandardIssue[];
  /** standards 模式：落盘的正文快照路径（预览高亮打开它）；未落盘为 null */
  textPath: string | null;
  /**
   * 正文来源文件（docx/pdf/xlsx 原件）的绝对路径；调用方未传或不适用时为 null。
   *
   * 有了它，前端「点击问题 → 原文」才能打开**原件**并按片段高亮（见
   * packages/ui/src/review/ReviewResultPanel.tsx 的 hasOriginal 分支）；
   * 缺失时前端退回只开提取正文，用户看到的就丢掉了原有版面。
   */
  sourcePath: string | null;
  summary: {
    /** 共识别出多少条引用（去重前） */
    total: number;
    ok: number;
    abolished: number;
    noYear: number;
    noVersion: number;
    notInLibrary: number;
    /** 库完全没有该标准体系，无法核对（区别于 missing 的「疑似笔误」） */
    familyNotCollected: number;
    missing: number;
    upcoming: number;
  } | null;
  /** standards 模式：判定覆盖度。库对某体系零覆盖时，相关引用只能判「无法核对」 */
  coverage: {
    /** 本文引用到的标准体系（ident 族，如 `GB` / `DL`） */
    citedFamilies: string[];
    /** 引用了但库中 0 条的体系 —— 报告必须据此加数据边界声明 */
    uncoveredFamilies: string[];
  } | null;
  /** terminology 模式：**命中的白名单词**（调用方应把命中的候选丢弃） */
  whitelisted: string[];
  /** terminology 模式：未命中、需要继续人工/模型判断的候选 */
  remaining: string[];
  /** rules 模式：条文/审点条目 */
  items: KnowledgeRuleItem[];
  /** 缓存缺失时的可执行提示（例如「请在桌面端登录后切换到办公模式以同步知识库」） */
  notice: string | null;
}

export const KnowledgeCheckOutputSchema = z
  .object({
      action: z.enum(KNOWLEDGE_CHECK_ACTIONS),
      stale: z.boolean(),
      cacheDir: z.string(),
      stamp: z
        .object({
          maxUpdatedAt: z.string().nullable(),
          fetchedAt: z.string(),
          count: z.number().int().nonnegative(),
        })
        .nullable(),
      issues: z.array(
        z.object({
          code: z.enum([
            "abolished",
            "no_year",
            "no_version",
            "not_in_library",
            "family_not_collected",
            "missing",
            "upcoming",
            "ok",
          ]),
          severity: z.enum(["error", "warning", "info", "none"]),
          quoted: z.string(),
          normalized: z.string(),
          line: z.number().int().positive(),
          startOffset: z.number().int().nonnegative(),
          endOffset: z.number().int().nonnegative(),
          libraryNo: z.string().nullable(),
          libraryName: z.string().nullable(),
          libraryStatus: z.enum(["current", "upcoming", "abolished", "unknown"]).nullable(),
          suggestion: z.string().nullable(),
          message: z.string(),
        }),
      ),
      textPath: z.string().nullable(),
      sourcePath: z.string().nullable(),
      summary: z
        .object({
          total: z.number().int().nonnegative(),
          ok: z.number().int().nonnegative(),
          abolished: z.number().int().nonnegative(),
          noYear: z.number().int().nonnegative(),
          noVersion: z.number().int().nonnegative(),
          notInLibrary: z.number().int().nonnegative(),
          familyNotCollected: z.number().int().nonnegative(),
          missing: z.number().int().nonnegative(),
          upcoming: z.number().int().nonnegative(),
        })
        .nullable(),
      coverage: z
        .object({
          citedFamilies: z.array(z.string()),
          uncoveredFamilies: z.array(z.string()),
        })
        .nullable(),
      whitelisted: z.array(z.string()),
      remaining: z.array(z.string()),
      items: z.array(
        z.object({
          libraryId: z.number().int(),
          libraryName: z.string(),
          ruleCode: z.string().nullable(),
          ruleName: z.string().nullable(),
          category: z.string().nullable(),
          clauseText: z.string().nullable(),
          checkPrompt: z.string().nullable(),
          severity: z.enum(["error", "warning", "info"]),
          mandatory: z.enum(["mandatory", "guidance"]),
          sourceLocation: z.string().nullable(),
        }),
      ),
    notice: z.string().nullable(),
  })
  .strict();

export const KnowledgeCheckOutputJsonSchema = toToolJsonSchema(KnowledgeCheckOutputSchema);
