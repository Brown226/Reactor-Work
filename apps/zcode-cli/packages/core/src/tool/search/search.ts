import { TOOL_SEARCH_DEFAULT_RESULTS, type ToolSearchCandidate } from "@zcode/contracts";
import { toModelVisibleMcpNamePart } from "../../mcp/name.js";

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const CJK_PATTERN = /[\u3400-\u9fff]/;
const CJK_QUERY_EXPANSIONS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/读取|查看|打开文件|读文件|文件内容/, ["read", "view", "open", "file", "content"]],
  [/写入|写文件|保存|创建文件/, ["write", "save", "create", "file"]],
  [/编辑|修改|替换|更改/, ["edit", "modify", "replace", "change", "patch"]],
  [/列出文件|文件列表|搜索文件|找文件|查找文件|目录/, ["list", "glob", "files", "directory", "find"]],
  [/搜索|查找|检索|查询/, ["search", "grep", "find", "query"]],
  [/命令|终端|执行|运行|脚本|命令行/, ["bash", "shell", "exec", "command", "terminal", "run"]],
  [/联网搜索|网络搜索|网页搜索|搜索网页/, ["websearch", "web", "search"]],
  [/网页|网址|链接|抓取|获取网页|请求/, ["web", "fetch", "http", "url", "page"]],
  [/发送|消息|通知/, ["message", "send", "post", "channel", "notify"]],
  [/频道|聊天/, ["channel", "slack", "chat", "message"]],
  [/文件|文档/, ["file", "document", "files"]],
  [/图片|图像|截图|照片/, ["image", "screenshot", "picture", "photo"]],
  [/浏览器|点击|鼠标|键盘|电脑|桌面/, ["browser", "click", "desktop", "computer", "screen", "screenshot"]],
  [/计划|待办|任务列表/, ["plan", "todo", "task", "list"]],
  [/代理|子代理|子任务|智能体/, ["agent", "subagent", "task"]],
  [/知识库|知识|资料/, ["knowledge", "document", "search"]],
  [/定时|计划任务|自动化/, ["cron", "schedule", "automation", "timer"]],
  [/取消|删除|暂停|停止/, ["cancel", "delete", "pause", "stop", "remove"]],
  [/日志|输出|结果/, ["log", "logs", "output", "result"]],
];

interface IndexedTool {
  tool: ToolSearchCandidate;
  weightedFrequency: Map<string, number>;
  tokens: Set<string>;
  nameTokens: Set<string>;
  mcpTokens: Set<string>;
  lowerText: string;
  lowerHint: string;
  lowerDescription: string;
  length: number;
  lowerName: string;
  lowerAliases: string[];
}

export function searchTools(
  query: string,
  catalog: readonly ToolSearchCandidate[],
  maxResults = TOOL_SEARCH_DEFAULT_RESULTS,
): string[] {
  const deferred = catalog.filter((tool) => tool.deferred);
  const select = /^select:(.+)$/i.exec(query);
  if (select)
    return [
      ...new Set(
        select[1]!.split(",").flatMap((value) => {
          const name = value.trim();
          const exact = resolveName(name, deferred) ?? resolveName(name, catalog);
          if (exact) return [exact.name];
          return catalog
            .filter(
              (tool) =>
                tool.mcp &&
                (tool.mcp.toolName === name ||
                  toModelVisibleMcpNamePart(tool.mcp.toolName) === name),
            )
            .map((tool) => tool.name);
        }),
      ),
    ];
  const text = query.toLowerCase().trim();
  const exact =
    deferred.find(
      (tool) =>
        tool.name.toLowerCase() === text ||
        tool.aliases?.some((alias) => alias.toLowerCase() === text) === true,
    ) ?? catalog.find((tool) => tool.name.toLowerCase() === text);
  if (exact) return [exact.name];
  if (text.startsWith("mcp__") && text.length > 5) {
    const names = deferred
      .filter((tool) => tool.name.toLowerCase().startsWith(text))
      .slice(0, maxResults)
      .map((tool) => tool.name);
    if (names.length > 0) return names;
  }

  const whitespaceTerms = text.split(/\s+/).filter(Boolean);
  const requiredTerms = uniqueStrings(
    whitespaceTerms
      .filter((term) => term.startsWith("+") && term.length > 1)
      .map((term) => term.slice(1)),
  );
  const plainTerms = whitespaceTerms
    .filter((term) => !(term.startsWith("+") && term.length > 1))
    .map((term) => term.slice(term.startsWith("+") ? 1 : 0));
  const requiredKeywords = expandKeywords(requiredTerms, text);
  const keywords = uniqueStrings([...expandKeywords(plainTerms, text), ...requiredKeywords]);
  if (keywords.length === 0) return [];

  const indexed = deferred.map(indexTool);
  const averageLength =
    indexed.reduce((total, doc) => total + doc.length, 0) / Math.max(1, indexed.length);
  const requiredGroups = requiredTerms.map((term) =>
    uniqueStrings([term, ...expandKeyword(term, text)]),
  );
  const stats = keywords.map((term) => {
    const pattern = literalPattern(term);
    const df = indexed.filter((doc) => hasTerm(doc, term, pattern)).length;
    return {
      term,
      pattern,
      idf: Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5)),
    };
  });

  return indexed
    .map((doc) => {
      if (
        !requiredGroups.every((group) => group.some((term) => hasTerm(doc, term, literalPattern(term))))
      ) {
        return { name: doc.tool.name, score: 0 };
      }
      let score = 0;
      for (const { term, pattern, idf } of stats) {
        let frequency = doc.weightedFrequency.get(term) ?? 0;
        if (frequency === 0) {
          if (pattern?.test(doc.lowerHint)) frequency += 2;
          if (pattern?.test(doc.lowerDescription)) frequency += 1;
          if (frequency === 0 && pattern?.test(doc.lowerText)) frequency += 1;
        }
        const partialName =
          frequency === 0 &&
          term.length >= 3 &&
          [...doc.nameTokens].some((token) => token.includes(term) && token !== term);
        if (frequency === 0 && partialName) {
          frequency = doc.mcpTokens.size > 0 ? 2.6 : 2.2;
        }
        if (frequency <= 0) continue;
        const lengthNorm = 1 - BM25_B + BM25_B * (doc.length / Math.max(1, averageLength));
        score += idf * ((frequency * (BM25_K1 + 1)) / (frequency + BM25_K1 * lengthNorm));
        if (doc.mcpTokens.has(term)) score += idf * 0.6;
      }
      if (score > 0) {
        const compactQuery = text.replace(/\s+/g, "_");
        if (doc.lowerName === compactQuery) score += 6;
        else if (doc.lowerName.startsWith(compactQuery) || doc.lowerName.includes(compactQuery))
          score += 2.5;
        if (
          doc.lowerAliases.some((alias) => alias === compactQuery || alias.includes(compactQuery))
        ) {
          score += 2;
        }
      }
      return { name: doc.tool.name, score };
    })
    .filter((tool) => tool.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, maxResults)
    .map((tool) => tool.name);
}

function resolveName(name: string, catalog: readonly ToolSearchCandidate[]) {
  return catalog.find((tool) => tool.name === name || tool.aliases?.includes(name));
}

function expandKeywords(terms: readonly string[], originalQuery: string): string[] {
  const expanded: string[] = [];
  for (const term of terms) {
    expanded.push(term);
    expanded.push(...expandKeyword(term, originalQuery));
  }
  return uniqueStrings(expanded);
}

function expandKeyword(term: string, originalQuery: string): string[] {
  const source = CJK_PATTERN.test(term) ? term : originalQuery;
  if (!CJK_PATTERN.test(source)) return [];
  const expansions: string[] = [];
  for (const [pattern, synonyms] of CJK_QUERY_EXPANSIONS) {
    if (pattern.test(source)) expansions.push(...synonyms);
  }
  return expansions;
}

function indexTool(tool: ToolSearchCandidate): IndexedTool {
  const weightedFrequency = new Map<string, number>();
  const tokens = new Set<string>();
  const nameTokens = new Set<string>();
  const mcpTokens = new Set<string>();
  const add = (token: string, weight: number) => {
    const normalized = token.toLowerCase();
    if (!normalized) return;
    tokens.add(normalized);
    weightedFrequency.set(normalized, (weightedFrequency.get(normalized) ?? 0) + weight);
  };
  const addName = (token: string, weight: number) => {
    const normalized = token.toLowerCase();
    if (!normalized) return;
    nameTokens.add(normalized);
    add(normalized, weight);
  };
  const addMcp = (token: string, weight: number) => {
    const normalized = token.toLowerCase();
    if (!normalized) return;
    mcpTokens.add(normalized);
    add(normalized, weight);
  };
  const mcp =
    tool.mcp ??
    (() => {
      const match = /^mcp__(.+?)__(.+)$/.exec(tool.name);
      return match ? { serverName: match[1]!, toolName: match[2]! } : undefined;
    })();
  if (mcp) {
    for (const token of nameTokensOf(`${mcp.serverName} ${mcp.toolName}`)) addMcp(token, 4);
  } else {
    for (const token of nameTokensOf(tool.name)) addName(token, 4);
  }
  for (const alias of tool.aliases ?? []) {
    for (const token of nameTokensOf(alias)) add(token, 3);
  }
  for (const token of tokenizeText(tool.searchHint ?? "")) add(token, 2);
  for (const token of tokenizeText(tool.description ?? "")) add(token, 1);
  const length = [...weightedFrequency.values()].reduce((total, value) => total + value, 0);
  const lowerHint = (tool.searchHint ?? "").toLowerCase();
  const lowerDescription = (tool.description ?? "").toLowerCase();
  return {
    tool,
    weightedFrequency,
    tokens,
    nameTokens,
    mcpTokens,
    lowerName: tool.name.toLowerCase(),
    lowerAliases: (tool.aliases ?? []).map((alias) => alias.toLowerCase()),
    lowerHint,
    lowerDescription,
    lowerText: [
      tool.name,
      mcp?.serverName ?? "",
      mcp?.toolName ?? "",
      ...(tool.aliases ?? []),
      tool.searchHint ?? "",
      tool.description ?? "",
    ]
      .join(" ")
      .toLowerCase(),
    length: Math.max(1, length),
  };
}

function nameTokensOf(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replaceAll(".", " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function tokenizeText(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}

function hasTerm(doc: IndexedTool, term: string, pattern: RegExp | undefined): boolean {
  if (doc.tokens.has(term)) return true;
  if (pattern?.test(doc.lowerText)) return true;
  return false;
}

function literalPattern(term: string): RegExp | undefined {
  if (CJK_PATTERN.test(term)) return undefined;
  return new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
