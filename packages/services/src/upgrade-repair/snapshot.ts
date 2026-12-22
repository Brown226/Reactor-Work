import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { insertRow, runInTransaction } from "./sqlite.js";

const ZCODE_PROVIDER = "glm";

export interface LegacySnapshotPlan {
  snapshotPath: string;
  meta: Record<string, unknown>;
  legacyTaskId: string;
  restoredTaskId: string;
  acpSessionId: string;
  workspacePath: string;
  workspaceIdentity: string;
  workspaceHash: string;
  workspaceKey: string;
  projectId: string;
  title: string;
  mode: string;
  model: string;
  traceId: string;
  createdAt: number;
  updatedAt: number;
  searchableText: string;
  metaJson: string;
  messages: Array<Record<string, unknown>>;
}

export interface SnapshotIndexEntry {
  path: string;
  legacyTaskId: string;
  acpSessionId: string;
  restoredTaskId: string;
  workspacePath: string;
  title: string;
  updatedAt: number;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function removeUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function jsonObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function jsonText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function messageContent(message: Record<string, unknown>): string {
  if (typeof message.content === "string") return message.content;
  if (message.content === undefined || message.content === null) return "";
  return String(message.content);
}

function messageCompletedAt(message: Record<string, unknown>, timestamp: number): number {
  return typeof message.timestamp === "number"
    ? message.timestamp + (optionalNumber(message.durationMs) ?? 0)
    : timestamp;
}

function projectIdFromPath(workspacePath: string): string {
  return "proj_" + workspacePath.replace(/^\//, "").replace(/\//g, "-");
}

function legacyToolName(tool: Record<string, unknown>): string {
  const raw = jsonObject(tool.raw);
  const meta = jsonObject(raw._meta);
  const claudeCode = jsonObject(meta.claudeCode);
  return (
    optionalString(claudeCode.toolName) ||
    optionalString(tool.toolName) ||
    optionalString(tool.name) ||
    optionalString(tool.kind) ||
    optionalString(tool.title) ||
    "legacy_tool"
  );
}

function legacyToolCallId(messageId: string, toolIndex: number, tool: Record<string, unknown>): string {
  return (
    optionalString(tool.id) ||
    optionalString(tool.callID) ||
    optionalString(tool.callId) ||
    `call_legacy_${messageId}_${toolIndex}`
  );
}

function buildToolPartData(
  tool: Record<string, unknown>,
  messageId: string,
  toolIndex: number,
  messageTimestamp: number,
  completedAt: number,
): Record<string, unknown> {
  const toolName = legacyToolName(tool);
  const input = jsonObject(tool.input);
  const metadata = removeUndefined({
    legacyRestore: true,
    legacyKind: optionalString(tool.kind),
    legacyStatus: optionalString(tool.status),
  });
  const status = optionalString(tool.status) || "completed";
  const startedAt = optionalNumber(tool.startedAt) ?? messageTimestamp;
  const endedAt = optionalNumber(tool.completedAt) ?? completedAt;
  let state: Record<string, unknown>;
  if (status === "running") {
    state = {
      status: "running",
      input,
      title: optionalString(tool.title) || toolName,
      metadata,
      time: { start: startedAt },
    };
  } else if (status === "pending") {
    state = { status: "pending", input, raw: jsonText(tool.raw || tool) };
  } else if (status === "failed" || status === "error" || status === "denied") {
    state = {
      status: "error",
      input,
      error: jsonText(tool.error || tool.output || status),
      metadata,
      time: { start: startedAt, end: endedAt },
    };
  } else {
    state = {
      status: "completed",
      input,
      output: jsonText(tool.output),
      title: optionalString(tool.title) || toolName,
      metadata,
      time: { start: startedAt, end: endedAt },
    };
  }
  return {
    type: "tool",
    callID: legacyToolCallId(messageId, toolIndex, tool),
    tool: toolName,
    state,
  };
}

function buildTextPartData(
  text: string,
  messageTimestamp: number,
  completedAt: number,
): Record<string, unknown> {
  return { type: "text", text, time: { start: messageTimestamp, end: completedAt } };
}

function buildReasoningPartData(
  text: string,
  messageTimestamp: number,
  completedAt: number,
): Record<string, unknown> {
  return { type: "reasoning", text, time: { start: messageTimestamp, end: completedAt } };
}

function buildPartDataList(
  message: Record<string, unknown>,
  messageId: string,
  messageTimestamp: number,
): Array<Record<string, unknown>> {
  const content = messageContent(message);
  const completedAt = messageCompletedAt(message, messageTimestamp);
  const tools = Array.isArray(message.tools) ? (message.tools as Array<Record<string, unknown>>) : [];
  const persistedParts = Array.isArray(message.parts)
    ? (message.parts as Array<Record<string, unknown>>)
    : [];
  const partDataList: Array<Record<string, unknown>> = [];
  if (message.role === "assistant" && persistedParts.length > 0) {
    for (const part of persistedParts) {
      if (part?.type === "content" && typeof part.content === "string" && part.content.length > 0) {
        partDataList.push(buildTextPartData(part.content, messageTimestamp, completedAt));
      } else if (
        part?.type === "thought" &&
        typeof part.content === "string" &&
        part.content.length > 0
      ) {
        partDataList.push(buildReasoningPartData(part.content, messageTimestamp, completedAt));
      } else if (part?.type === "tool-call" && Number.isInteger(part.toolIndex)) {
        const tool = tools[Number(part.toolIndex)];
        if (tool) {
          partDataList.push(
            buildToolPartData(tool, messageId, Number(part.toolIndex), messageTimestamp, completedAt),
          );
        }
      }
    }
  } else {
    const thought = optionalString(message.thought);
    if (message.role === "assistant" && thought) {
      partDataList.push(buildReasoningPartData(thought, messageTimestamp, completedAt));
    }
    if (content.length > 0) {
      partDataList.push(buildTextPartData(content, messageTimestamp, completedAt));
    }
    for (const [toolIndex, tool] of tools.entries()) {
      partDataList.push(buildToolPartData(tool, messageId, toolIndex, messageTimestamp, completedAt));
    }
  }
  const hasVisibleText = partDataList.some(
    (part) =>
      (part.type === "text" || part.type === "reasoning") &&
      typeof part.text === "string" &&
      part.text.length > 0,
  );
  if (!hasVisibleText && content.length > 0) {
    partDataList.push(buildTextPartData(content, messageTimestamp, completedAt));
  }
  return partDataList;
}

export function buildLegacySnapshotPlan(snapshotPath: string): LegacySnapshotPlan | null {
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const meta = jsonObject(raw.meta);
  const messages = Array.isArray(raw.messages)
    ? (raw.messages as Array<Record<string, unknown>>)
    : [];
  const workspacePath = optionalString(meta.workspacePath) || "";
  if (!workspacePath) return null;
  const legacyTaskId = String(meta.taskId || basename(snapshotPath, ".json"));
  const acpSessionId = optionalString(meta.acpSessionId) || "";
  const restoredTaskId = acpSessionId || legacyTaskId;
  const workspaceIdentity = optionalString(meta.workspaceIdentity) || "";
  const workspaceHash = basename(dirname(snapshotPath));
  const title = optionalString(meta.title) || "Untitled session";
  const mode = optionalString(meta.mode) || "build";
  const model = optionalString(meta.model) || "";
  const traceId = optionalString(meta.traceId) || `zcode-${restoredTaskId}`;
  const createdAt = optionalNumber(meta.createdAt) ?? Date.now();
  const updatedAt = optionalNumber(meta.updatedAt) ?? createdAt;
  const normalizedMeta = removeUndefined({
    ...meta,
    taskId: restoredTaskId,
    traceId,
    title,
    workspacePath,
    workspaceIdentity: workspaceIdentity || undefined,
    createdAt,
    updatedAt,
    mode,
    model: model || undefined,
    thoughtLevel: optionalString(meta.thoughtLevel),
    runtimeEpoch: optionalNumber(meta.runtimeEpoch),
    provider: ZCODE_PROVIDER,
    legacyTaskId,
    restoredTaskId,
    workspaceHash,
    messageCount: messages.length,
    migrationSource: undefined,
  });
  return {
    snapshotPath,
    meta,
    legacyTaskId,
    restoredTaskId,
    acpSessionId,
    workspacePath,
    workspaceIdentity,
    workspaceHash,
    workspaceKey: workspaceIdentity.trim() || workspacePath,
    projectId: projectIdFromPath(workspacePath),
    title,
    mode,
    model,
    traceId,
    createdAt,
    updatedAt,
    searchableText: messages.map((message) => String(message.content || "")).join("\n"),
    metaJson: JSON.stringify(normalizedMeta),
    messages,
  };
}

function collectSnapshotFiles(rootDirs: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".json") && !entry.name.endsWith(".deleted.json")) {
        files.push(fullPath);
      }
    }
  };
  for (const root of rootDirs) walk(root, 0);
  return files.sort();
}

export function scanLegacySnapshots(rootDirs: readonly string[]): Map<string, SnapshotIndexEntry> {
  const index = new Map<string, SnapshotIndexEntry>();
  const add = (key: string, entry: SnapshotIndexEntry) => {
    if (key && !index.has(key)) index.set(key, entry);
  };
  for (const filePath of collectSnapshotFiles(rootDirs)) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const meta = jsonObject((raw as Record<string, unknown>).meta);
    const filenameId = basename(filePath, ".json");
    const legacyTaskId = String(meta.taskId || filenameId);
    const acpSessionId = optionalString(meta.acpSessionId) || "";
    const restoredTaskId = acpSessionId || legacyTaskId;
    const workspacePath = optionalString(meta.workspacePath) || "";
    const entry: SnapshotIndexEntry = {
      path: filePath,
      legacyTaskId,
      acpSessionId,
      restoredTaskId,
      workspacePath,
      title: optionalString(meta.title) || "Untitled session",
      updatedAt: optionalNumber(meta.updatedAt) ?? 0,
    };
    add(filenameId, entry);
    add(legacyTaskId, entry);
    add(acpSessionId, entry);
    add(restoredTaskId, entry);
  }
  return index;
}

export function restoreLegacySnapshotSession(
  db: DatabaseSync,
  plan: LegacySnapshotPlan,
): boolean {
  const existing = db.prepare("SELECT id FROM session WHERE id = ?").get(plan.restoredTaskId);
  if (existing) return false;
  let restored = false;
  runInTransaction(db, () => {
    const inserted = insertRow(db, "session", {
      id: plan.restoredTaskId,
      project_id: plan.projectId,
      workspace_id: plan.workspaceHash,
      slug: plan.restoredTaskId,
      directory: plan.workspacePath,
      path: plan.workspacePath,
      title: plan.title,
      version: "0.14.5",
      time_created: plan.createdAt,
      time_updated: plan.updatedAt,
      task_type: "interactive",
      title_source: "first_input",
      trace_id: plan.traceId,
    });
    if (!inserted) return;
    restored = true;
    let latestUserMessageId = "";
    for (const [index, message] of plan.messages.entries()) {
      const messageTimestamp = optionalNumber(message.timestamp) ?? plan.updatedAt;
      const completedAt = messageCompletedAt(message, messageTimestamp);
      const messageId = `msg_legacy_${plan.restoredTaskId}_${index}`;
      const role = message.role === "assistant" ? "assistant" : "user";
      const baseMessageData = {
        role,
        time: removeUndefined({
          created: messageTimestamp,
          completed: role === "assistant" ? completedAt : undefined,
        }),
        agent: "zcode-agent",
      };
      const messageData =
        role === "assistant"
          ? {
              ...baseMessageData,
              content: message.content,
              modelId: message.model || plan.model || "unknown",
              providerId: ZCODE_PROVIDER,
              mode: plan.mode,
              path: { cwd: plan.workspacePath, root: plan.workspacePath },
              cost: 0,
              tokens: {
                input: 0,
                output: 0,
                reasoning: 0,
                cache: { read: 0, write: 0 },
              },
              finish: "stop",
              ...(latestUserMessageId ? { parentID: latestUserMessageId } : {}),
              ...(Array.isArray(message.tools) && message.tools.length > 0
                ? {
                    toolCalls: (message.tools as Array<Record<string, unknown>>).map(
                      (tool, toolIndex) => ({
                        id: `tool_${messageId}_${toolIndex}`,
                        toolName: tool.title || "",
                        kind: tool.kind || "other",
                        status: tool.status || "completed",
                        input: tool.input || {},
                        output: tool.output || "",
                        ...(tool.raw ? { raw: tool.raw } : {}),
                      }),
                    ),
                  }
                : {}),
              ...(message.characterCount !== undefined
                ? { characterCount: message.characterCount }
                : {}),
              ...(message.turnIndex !== undefined ? { turnIndex: message.turnIndex } : {}),
            }
          : {
              ...baseMessageData,
              content: message.content,
              modelSelection: {
                providerId: ZCODE_PROVIDER,
                modelId: message.model || plan.model || "unknown",
              },
              model: {},
              ...(message.characterCount !== undefined
                ? { characterCount: message.characterCount }
                : {}),
              ...(message.turnIndex !== undefined ? { turnIndex: message.turnIndex } : {}),
            };
      insertRow(db, "message", {
        id: messageId,
        session_id: plan.restoredTaskId,
        time_created: messageTimestamp,
        time_updated: messageTimestamp,
        data: JSON.stringify(removeUndefined(messageData)),
      });
      const partDataList = buildPartDataList(message, messageId, messageTimestamp);
      for (const [partIndex, partData] of partDataList.entries()) {
        const partTimestamp = messageTimestamp + partIndex;
        insertRow(db, "part", {
          id: `part_legacy_${plan.restoredTaskId}_${String(index).padStart(4, "0")}_${String(
            partIndex,
          ).padStart(4, "0")}`,
          message_id: messageId,
          session_id: plan.restoredTaskId,
          time_created: partTimestamp,
          time_updated: partTimestamp,
          data: JSON.stringify(partData),
        });
      }
      if (role === "user") latestUserMessageId = messageId;
    }
  });
  return restored;
}
