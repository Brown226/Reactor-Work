import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  expandModelIoRecords,
  readModelIoJsonl,
  type ModelIoJsonlEntry,
  type ModelIoRequest,
} from "./model-io.js";

type JsonRecord = Record<string, unknown>;

export type ReplayPrefixClassification =
  | "initial"
  | "identical"
  | "append_only"
  | "prefix_changed_system"
  | "prefix_changed_tools"
  | "messages_changed";

export interface ReplayUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  cacheHitRate: number | null;
}

export interface ReplayRequestReport {
  requestIndex: number;
  model?: string;
  querySource?: string;
  requestId?: string;
  attempt?: number;
  startedAt?: number;
  durationMs?: number;
  messageCount: number;
  toolCount: number;
  toolNames: string[];
  estimated: {
    systemTokens: number;
    toolSchemaTokens: number;
    messageTokens: number;
    totalInputTokens: number;
  };
  usage: ReplayUsage | null;
  prefix: {
    hash: string;
    classification: ReplayPrefixClassification;
    stablePrefixTokens: number;
    firstDifferenceSection?: "system" | "tools" | "messages";
    firstDifferenceMessageIndex?: number;
    firstDifferenceTokenEstimate?: number;
  };
  response: {
    textChars: number;
    toolCallCount: number;
    finishReason?: string;
  };
}

export interface ReplayReport {
  schemaVersion: 1;
  generatedAt: string;
  source: string;
  querySource: string;
  requestCount: number;
  totalDurationMs: number;
  usage: ReplayUsage & { requestsWithUsage: number };
  estimate: {
    firstInputTokens: number;
    lastInputTokens: number;
    maxInputTokens: number;
    firstToolSchemaTokens: number;
    lastToolSchemaTokens: number;
    maxToolSchemaTokens: number;
  };
  prefix: {
    counts: Record<ReplayPrefixClassification, number>;
    stableRequestCount: number;
    stableRatio: number;
    totalStablePrefixTokens: number;
    averageStablePrefixTokens: number;
    firstDifferenceSamples: Array<{
      requestIndex: number;
      classification: ReplayPrefixClassification;
      section?: "system" | "tools" | "messages";
      messageIndex?: number;
      stablePrefixTokens: number;
      firstDifferenceTokenEstimate?: number;
    }>;
  };
  requests: ReplayRequestReport[];
  insights: string[];
}

export interface ReplayReportOptions {
  querySource?: string;
  includeAuxiliary?: boolean;
}

interface RequestSnapshot {
  systemJson: string;
  toolsJson: string;
  messageJsons: string[];
  systemTokens: number;
  toolTokens: number;
  messageTokens: number[];
  bodyWithoutPrefix: string;
}

export async function writeModelIoReplayReport(input: {
  inputPath: string;
  outDir: string;
  querySource?: string;
}): Promise<ReplayReport> {
  const report = analyzeModelIoEntries(await readModelIoJsonl(input.inputPath), {
    querySource: input.querySource,
    source: basename(input.inputPath),
  });
  await mkdir(input.outDir, { recursive: true });
  await writeFile(
    join(input.outDir, "replay_report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(input.outDir, "replay_report.md"), renderReplayMarkdown(report), "utf8");
  return report;
}

export function analyzeModelIoEntries(
  entries: readonly ModelIoJsonlEntry[],
  options: ReplayReportOptions & { source?: string } = {},
): ReplayReport {
  const querySource = options.querySource ?? "main_turn";
  const expanded = expandModelIoRecords(
    entries.filter((entry) => entry.type === undefined || entry.type === "model_io"),
  );
  const filtered = expanded.filter((entry) => {
    if (querySource === "all") return true;
    if (querySource === "main_turn" && options.includeAuxiliary) {
      return entry.querySource === undefined || entry.querySource === "main_turn";
    }
    return (entry.querySource ?? "main_turn") === querySource;
  });

  const requests: ReplayRequestReport[] = [];
  let previous: RequestSnapshot | undefined;
  let previousEntry: ModelIoJsonlEntry | undefined;
  let totalDurationMs = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalTokens = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalReasoning = 0;
  let requestsWithUsage = 0;
  const counts: Record<ReplayPrefixClassification, number> = {
    initial: 0,
    identical: 0,
    append_only: 0,
    prefix_changed_system: 0,
    prefix_changed_tools: 0,
    messages_changed: 0,
  };

  for (const entry of filtered) {
    const body = asRecord(entry.request?.body) ?? {};
    const snapshot = readRequestSnapshot(entry.request, body);
    const usage = readUsage(entry.response);
    const durationMs = readDurationMs(entry, previousEntry);
    const startedAt = readEpochMs(entry.startedAt);
    const messageCount = snapshot.messageJsons.length;
    const toolNames = readToolNames(entry.request, body);
    const comparison = comparePrefix(previous, snapshot);
    const requestIndex = requests.length;
    const hash = createHash("sha256")
      .update(`${snapshot.systemJson}\n${snapshot.toolsJson}\n${snapshot.messageJsons.join("\n")}`)
      .digest("hex")
      .slice(0, 16);
    const report: ReplayRequestReport = {
      requestIndex,
      ...defined({
        model: readString(body.model) ?? readString(entry.model),
        querySource: entry.querySource,
        requestId: readString(entry.requestId),
        attempt: readNumber(entry.attempt),
        startedAt,
        durationMs,
      }),
      messageCount,
      toolCount: toolNames.length > 0 ? toolNames.length : readTools(body).length,
      toolNames,
      estimated: {
        systemTokens: snapshot.systemTokens,
        toolSchemaTokens: snapshot.toolTokens,
        messageTokens: sum(snapshot.messageTokens),
        totalInputTokens: snapshot.systemTokens + snapshot.toolTokens + sum(snapshot.messageTokens),
      },
      usage,
      prefix: {
        hash,
        classification: comparison.classification,
        stablePrefixTokens: comparison.stablePrefixTokens,
        ...defined({
          firstDifferenceSection: comparison.firstDifferenceSection,
          firstDifferenceMessageIndex: comparison.firstDifferenceMessageIndex,
          firstDifferenceTokenEstimate: comparison.firstDifferenceTokenEstimate,
        }),
      },
      response: {
        textChars: readString(entry.response?.text)?.length ?? 0,
        toolCallCount: Array.isArray(entry.response?.toolCalls)
          ? entry.response.toolCalls.length
          : 0,
        ...defined({ finishReason: readString(entry.response?.finishReason) }),
      },
    };
    requests.push(report);
    counts[comparison.classification] += 1;
    if (durationMs !== undefined) totalDurationMs += durationMs;
    if (usage) {
      requestsWithUsage += 1;
      totalInput += usage.inputTokens;
      totalOutput += usage.outputTokens;
      totalTokens += usage.totalTokens;
      totalCacheRead += usage.cacheReadTokens;
      totalCacheWrite += usage.cacheWriteTokens;
      totalReasoning += usage.reasoningTokens;
    }
    previous = snapshot;
    previousEntry = entry;
  }

  const stableRequestCount = counts.append_only + counts.identical;
  const totalStablePrefixTokens = requests.reduce(
    (accumulator, request) => accumulator + request.prefix.stablePrefixTokens,
    0,
  );
  const firstInput = requests[0]?.estimated.totalInputTokens ?? 0;
  const lastInput = requests.at(-1)?.estimated.totalInputTokens ?? 0;
  const firstToolSchema = requests[0]?.estimated.toolSchemaTokens ?? 0;
  const lastToolSchema = requests.at(-1)?.estimated.toolSchemaTokens ?? 0;
  const report: ReplayReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: options.source ?? "model-io",
    querySource,
    requestCount: requests.length,
    totalDurationMs,
    usage: {
      inputTokens: totalInput,
      outputTokens: totalOutput,
      totalTokens,
      cacheReadTokens: totalCacheRead,
      cacheWriteTokens: totalCacheWrite,
      reasoningTokens: totalReasoning,
      cacheHitRate: totalInput > 0 ? round4(totalCacheRead / totalInput) : null,
      requestsWithUsage,
    },
    estimate: {
      firstInputTokens: firstInput,
      lastInputTokens: lastInput,
      maxInputTokens: Math.max(0, ...requests.map((request) => request.estimated.totalInputTokens)),
      firstToolSchemaTokens: firstToolSchema,
      lastToolSchemaTokens: lastToolSchema,
      maxToolSchemaTokens: Math.max(
        0,
        ...requests.map((request) => request.estimated.toolSchemaTokens),
      ),
    },
    prefix: {
      counts,
      stableRequestCount,
      stableRatio: requests.length > 0 ? round4(stableRequestCount / requests.length) : 0,
      totalStablePrefixTokens,
      averageStablePrefixTokens:
        requests.length > 0 ? Math.round(totalStablePrefixTokens / requests.length) : 0,
      firstDifferenceSamples: requests
        .filter((request) => request.requestIndex > 0)
        .slice(0, 12)
        .map((request) => ({
          requestIndex: request.requestIndex,
          classification: request.prefix.classification,
          stablePrefixTokens: request.prefix.stablePrefixTokens,
          ...defined({
            section: request.prefix.firstDifferenceSection,
            messageIndex: request.prefix.firstDifferenceMessageIndex,
            firstDifferenceTokenEstimate: request.prefix.firstDifferenceTokenEstimate,
          }),
        })),
    },
    requests,
    insights: buildInsights(requests, counts),
  };
  return report;
}

function buildInsights(
  requests: readonly ReplayRequestReport[],
  counts: Record<ReplayPrefixClassification, number>,
): string[] {
  const insights: string[] = [];
  if (requests.length === 0) {
    insights.push("No model-io request matched the selected querySource.");
    return insights;
  }
  const unstableChanges = counts.messages_changed + counts.prefix_changed_tools + counts.prefix_changed_system;
  if (counts.identical > 0) {
    insights.push(`${counts.identical} request(s) are byte-identical to the previous request.`);
  }
  if (unstableChanges > 0) {
    const prefixChanges = counts.prefix_changed_system + counts.prefix_changed_tools;
    insights.push(
      `${unstableChanges} request(s) rewrote the prefix before the final appended message` +
        (prefixChanges > 0
          ? ` (${counts.prefix_changed_system} system, ${counts.prefix_changed_tools} tools).`
          : "."),
    );
  }
  const first = requests[0]!;
  const last = requests.at(-1)!;
  if (last.estimated.totalInputTokens > first.estimated.totalInputTokens) {
    const growth = last.estimated.totalInputTokens - first.estimated.totalInputTokens;
    insights.push(
      `Estimated input grew by ${growth} tokens (${first.estimated.totalInputTokens} -> ${last.estimated.totalInputTokens}); each later request re-reads the shared prefix.`,
    );
  }
  const toolHeavy = requests.filter((request) => request.estimated.toolSchemaTokens > 20_000);
  if (toolHeavy.length > 0) {
    insights.push(
      `${toolHeavy.length} request(s) carry more than 20k estimated tool-schema tokens (max ${Math.max(
        ...toolHeavy.map((request) => request.estimated.toolSchemaTokens),
      )}); Tool Search deferral is likely worthwhile.`,
    );
  }
  const zeroCache = requests.filter(
    (request) => request.usage && request.usage.inputTokens > 2_000 && request.usage.cacheReadTokens === 0,
  );
  if (zeroCache.length > 0) {
    insights.push(
      `${zeroCache.length} large request(s) report zero cache reads; inspect prefix stability before tuning the model.`,
    );
  }
  return insights;
}

function readRequestSnapshot(request: ModelIoRequest | undefined, body: JsonRecord): RequestSnapshot {
  const system = body.system ?? null;
  const tools = readTools(body);
  const messagesFromRequest = Array.isArray(request?.messages) ? request.messages : undefined;
  const messagesFromBody = Array.isArray(body.messages) ? body.messages : undefined;
  const messages = messagesFromRequest ?? messagesFromBody ?? [];
  const systemJson = canonicalJson(system);
  const toolsJson = canonicalJson(tools);
  const messageJsons = messages.map((message) => canonicalJson(message));
  const bodyWithoutPrefix = canonicalJson(
    Object.fromEntries(Object.entries(body).filter(([key]) => key !== "system" && key !== "tools")),
  );
  return {
    systemJson,
    toolsJson,
    messageJsons,
    systemTokens: estimateTokensFromJson(system),
    toolTokens: estimateTokensFromJson(tools),
    messageTokens: messageJsons.map(estimateTextTokens),
    bodyWithoutPrefix,
  };
}

function comparePrefix(
  previous: RequestSnapshot | undefined,
  current: RequestSnapshot,
): {
  classification: ReplayPrefixClassification;
  stablePrefixTokens: number;
  firstDifferenceSection?: "system" | "tools" | "messages";
  firstDifferenceMessageIndex?: number;
  firstDifferenceTokenEstimate?: number;
} {
  if (!previous) {
    return {
      classification: "initial",
      stablePrefixTokens: current.systemTokens + current.toolTokens + sum(current.messageTokens),
    };
  }
  const sameSystem = previous.systemJson === current.systemJson;
  const sameTools = previous.toolsJson === current.toolsJson;
  if (sameSystem && sameTools) {
    const minMessages = Math.min(previous.messageJsons.length, current.messageJsons.length);
    let firstMessageDifference = -1;
    for (let index = 0; index < minMessages; index += 1) {
      if (previous.messageJsons[index] !== current.messageJsons[index]) {
        firstMessageDifference = index;
        break;
      }
    }
    if (firstMessageDifference === -1 && current.messageJsons.length >= previous.messageJsons.length) {
      const sharedMessages = sum(previous.messageTokens);
      const stable = current.systemTokens + current.toolTokens + sharedMessages;
      if (current.messageJsons.length === previous.messageJsons.length) {
        return {
          classification: "identical",
          stablePrefixTokens: stable,
          firstDifferenceTokenEstimate: stable,
        };
      }
      return {
        classification: "append_only",
        stablePrefixTokens: stable,
        firstDifferenceSection: "messages",
        firstDifferenceMessageIndex: previous.messageJsons.length,
        firstDifferenceTokenEstimate: stable,
      };
    }
    const differenceIndex =
      firstMessageDifference === -1 ? minMessages : firstMessageDifference;
    const stableBase =
      current.systemTokens +
      current.toolTokens +
      sum(current.messageTokens.slice(0, differenceIndex));
    const previousMessage = previous.messageJsons[differenceIndex];
    const currentMessage = current.messageJsons[differenceIndex];
    const commonChars =
      previousMessage !== undefined && currentMessage !== undefined
        ? commonPrefixLength(previousMessage, currentMessage)
        : 0;
    return {
      classification: "messages_changed",
      stablePrefixTokens: stableBase,
      firstDifferenceSection: "messages",
      firstDifferenceMessageIndex: differenceIndex,
      firstDifferenceTokenEstimate: stableBase + estimateTextTokens(currentMessage?.slice(0, commonChars) ?? ""),
    };
  }
  if (!sameSystem) {
    return {
      classification: "prefix_changed_system",
      stablePrefixTokens: 0,
      firstDifferenceSection: "system",
      firstDifferenceTokenEstimate: 0,
    };
  }
  return {
    classification: "prefix_changed_tools",
    stablePrefixTokens: current.systemTokens,
    firstDifferenceSection: "tools",
    firstDifferenceTokenEstimate: current.systemTokens,
  };
}

function readUsage(response: JsonRecord | undefined): ReplayUsage | null {
  const usage = asRecord(response?.usage);
  if (!usage) return null;
  const inputTokens = readNumber(usage.inputTokens) ?? 0;
  const outputTokens = readNumber(usage.outputTokens) ?? 0;
  const cacheReadTokens = readNumber(usage.cacheReadTokens) ?? 0;
  const cacheWriteTokens = readNumber(usage.cacheWriteTokens) ?? 0;
  const reasoningTokens = readNumber(usage.reasoningTokens) ?? 0;
  const totalTokens = readNumber(usage.totalTokens) ?? inputTokens + outputTokens;
  if (
    inputTokens === 0 &&
    outputTokens === 0 &&
    totalTokens === 0 &&
    cacheReadTokens === 0 &&
    cacheWriteTokens === 0 &&
    reasoningTokens === 0
  ) {
    return null;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    cacheHitRate: inputTokens > 0 ? round4(cacheReadTokens / inputTokens) : null,
  };
}

function readToolNames(request: ModelIoRequest | undefined, body: JsonRecord): string[] {
  const toolNames =
    Array.isArray(request?.toolNames) && request.toolNames.every((name) => typeof name === "string")
      ? (request.toolNames as string[])
      : readTools(body)
          .map((tool) => (isRecord(tool) ? readString(tool.name) : undefined))
          .filter((name): name is string => name !== undefined);
  return toolNames;
}

function readTools(body: JsonRecord): unknown[] {
  return Array.isArray(body.tools) ? body.tools : [];
}

function readDurationMs(
  entry: ModelIoJsonlEntry,
  previous: ModelIoJsonlEntry | undefined,
): number | undefined {
  const direct = readNumber(entry.durationMs);
  if (direct !== undefined) return Math.max(0, Math.round(direct));
  const started = readEpochMs(entry.startedAt);
  const completed = readEpochMs(entry.completedAt);
  if (started !== undefined && completed !== undefined && completed >= started) {
    return Math.round(completed - started);
  }
  const previousCompleted = readEpochMs(previous?.completedAt);
  if (started !== undefined && previousCompleted !== undefined && started >= previousCompleted) {
    return undefined;
  }
  return undefined;
}

function readEpochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  return undefined;
}

export function estimateTokensFromJson(value: unknown): number {
  return estimateTextTokens(canonicalJson(value));
}

export function estimateTextTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of text) {
    if ((character.codePointAt(0) ?? 0) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

export function renderReplayMarkdown(report: ReplayReport): string {
  const lines = [
    "# Model-IO Offline Replay Report",
    "",
    `- Source: \`${report.source}\``,
    `- Query source: \`${report.querySource}\``,
    `- Requests: **${report.requestCount}**`,
    `- Total recorded duration: ${report.totalDurationMs} ms`,
    `- Recorded usage: input ${report.usage.inputTokens}, output ${report.usage.outputTokens}, cache read ${report.usage.cacheReadTokens} (hit rate ${report.usage.cacheHitRate ?? "n/a"})`,
    `- Estimated input tokens: first ${report.estimate.firstInputTokens}, last ${report.estimate.lastInputTokens}, max ${report.estimate.maxInputTokens}`,
    `- Estimated tool schema tokens: first ${report.estimate.firstToolSchemaTokens}, last ${report.estimate.lastToolSchemaTokens}, max ${report.estimate.maxToolSchemaTokens}`,
    `- Prefix stability: ${report.prefix.stableRequestCount}/${Math.max(0, report.requestCount - 1)} non-initial requests append-only or identical (counts: ${JSON.stringify(report.prefix.counts)})`,
    "",
    "## Requests",
    "",
    "| # | Query | Messages | Tools | Est. input | Tool schema | Report input | Cache read | Prefix | Stable prefix | Duration ms |",
    "|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|",
    ...report.requests.map(
      (request) =>
        `| ${request.requestIndex} | ${request.querySource ?? "-"} | ${request.messageCount} | ${request.toolCount} | ${request.estimated.totalInputTokens} | ${request.estimated.toolSchemaTokens} | ${request.usage?.inputTokens ?? "-"} | ${request.usage?.cacheReadTokens ?? "-"} | ${request.prefix.classification} | ${request.prefix.stablePrefixTokens} | ${request.durationMs ?? "-"} |`,
    ),
    "",
    "## Insights",
    "",
    ...(report.insights.length > 0 ? report.insights.map((insight) => `- ${insight}`) : ["- None"]),
    "",
  ];
  return lines.join("\n");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as JsonRecord;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  return index;
}

function asRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function isRecord(value: unknown): value is JsonRecord {
  return asRecord(value) !== undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function sum(values: readonly number[]): number {
  return values.reduce((accumulator, value) => accumulator + value, 0);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}
