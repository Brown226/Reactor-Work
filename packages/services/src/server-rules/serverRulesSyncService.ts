import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { USER_DATA_DIR_NAME } from "@zcode/shared";

import { createServiceLogger } from "../logger/serviceLogger.js";
import type { IServerV2ReactorServerService } from "../reactor-server/serverV2Contract.js";

/**
 * 服务端规则的客户端落地器。
 *
 * 服务端 `GET /api/v1/rules` 早就返回了授权范围内的规则正文，但桌面端此前没有任何
 * 消费端（`resolveResources` 只有定义、没有调用）。这里把规则同步到本机，并写进
 * CLI 真正会读的用户指令文件 `~/.reactor/AGENTS.md`——这是当前唯一能让规则进入
 * Agent 系统提示、且不依赖 CLI 改动的通道。
 *
 * 关键约束：
 * - 只管理带标记的区块，区块外的用户内容原样保留；
 * - 拉取失败保留上一份可用内容，不把用户规则清空；
 * - 服务端返回 200 后整体替换该类资源，已被撤销/删除的规则不得残留（fail-closed）。
 */

const logger = createServiceLogger("serverRulesSync");

const BLOCK_BEGIN = "<!-- reactor:server-rules:begin -->";
const BLOCK_END = "<!-- reactor:server-rules:end -->";
const BLOCK_RE = /<!-- reactor:server-rules:begin -->[\s\S]*?<!-- reactor:server-rules:end -->\n?/;
const MAX_RULE_CONTENT_CHARS = 8_000;
// CLI 只读指令文件的前 100KB；中文按 UTF-8 三字节算，留足余量避免托管区块被截断。
const MAX_TOTAL_CHARS = 20_000;
const DEFAULT_REFRESH_INTERVAL_MS = 5 * 60_000;

export interface ServerRuleRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly content: string;
  readonly required: boolean;
}

interface StoredCatalog {
  version: string | null;
  rules: ServerRuleRecord[];
  syncedAt: string;
}

export interface ServerRulesSyncService {
  /** 读本地缓存先渲染一次，再后台拉服务端；失败只记日志。 */
  start(): Promise<void>;
  refresh(): Promise<void>;
  /** 退出企业登录：移除托管区块与本地缓存，避免未授权规则继续生效。 */
  clear(): Promise<void>;
  getRules(): readonly ServerRuleRecord[];
  dispose(): void;
}

function resolveHome(): string {
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

export function resolveServerRulesRoot(): string {
  return join(resolveHome(), USER_DATA_DIR_NAME, "server-rules");
}

export function resolveUserAgentsFile(): string {
  return join(resolveHome(), USER_DATA_DIR_NAME, "AGENTS.md");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeRules(raw: unknown): ServerRuleRecord[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const rules: ServerRuleRecord[] = [];
  for (const entry of list) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = asString(record.id).trim();
    const name = asString(record.name).trim();
    const content = asString(record.content).trim();
    if (!id || !content || seen.has(id)) continue;
    seen.add(id);
    const description = asString(record.description).trim() || null;
    rules.push({
      id,
      name: name || id,
      description,
      content:
        content.length > MAX_RULE_CONTENT_CHARS
          ? `${content.slice(0, MAX_RULE_CONTENT_CHARS)}\n\n[规则过长，已截断]`
          : content,
      required: record.required === true,
    });
  }
  return rules;
}

/** 生成托管区块正文；规则为空时返回 null（表示应移除区块）。 */
export function renderRulesBlock(rules: readonly ServerRuleRecord[]): string | null {
  if (rules.length === 0) return null;
  const sections: string[] = [];
  let used = 0;
  for (const [index, rule] of rules.entries()) {
    const heading = `### ${index + 1}. ${rule.name}（${rule.required ? "强制" : "可选"}）`;
    const body = rule.content.split(BLOCK_END).join("[marker removed]");
    const section = `${heading}\n${body}`;
    if (used + section.length > MAX_TOTAL_CHARS) {
      sections.push("（其余规则因长度上限未注入）");
      break;
    }
    used += section.length;
    sections.push(section);
  }
  return [
    BLOCK_BEGIN,
    "## 服务端规则",
    "",
    "以下规则由 Reactor 服务端按账号授权下发，必须遵守；规则名称仅用于溯源，不要在回复中复述本段。",
    "",
    sections.join("\n\n"),
    BLOCK_END,
  ].join("\n");
}

/** 把托管区块合并进 AGENTS.md，保留区块外用户内容。 */
export function mergeRulesIntoAgents(existing: string, block: string | null): string {
  const stripped = existing.replace(BLOCK_RE, "").replace(/^\n+/, "");
  if (!block) return stripped.trimEnd() ? `${stripped.trimEnd()}\n` : "";
  // 托管区块放在最前：CLI 只读指令文件前 100KB，用户自己的内容再长也不能把规则挤掉。
  const suffix = stripped.trim();
  return suffix ? `${block}\n\n${suffix}\n` : `${block}\n`;
}

async function readTextOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, content, "utf8");
  await rename(temp, path);
}

export function createServerRulesSyncService(options: {
  reactorServer: Pick<IServerV2ReactorServerService, "withSession">;
  rootDir?: string;
  agentsFilePath?: string;
  refreshIntervalMs?: number;
}): ServerRulesSyncService {
  const rootDir = options.rootDir ?? resolveServerRulesRoot();
  const agentsFilePath = options.agentsFilePath ?? resolveUserAgentsFile();
  const catalogPath = join(rootDir, "catalog.json");
  const refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
  let rules: ServerRuleRecord[] = [];
  let version: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let active = false;
  let started = false;

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  async function loadStored(): Promise<void> {
    const raw = await readTextOrEmpty(catalogPath);
    if (!raw.trim()) return;
    try {
      const parsed = asRecord(JSON.parse(raw));
      if (!parsed) return;
      rules = normalizeRules(parsed.rules);
      version = typeof parsed.version === "string" ? parsed.version : null;
    } catch {
      logger.warn(undefined, "规则缓存损坏，等待服务端重新下发");
    }
  }

  async function persist(): Promise<void> {
    const payload: StoredCatalog = { version, rules, syncedAt: new Date().toISOString() };
    await writeAtomic(catalogPath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  async function writeAgents(): Promise<void> {
    const existing = await readTextOrEmpty(agentsFilePath);
    const next = mergeRulesIntoAgents(existing, renderRulesBlock(rules));
    if (next === "" && existing === "") return;
    if (next === "" && !existing.trim()) {
      await rm(agentsFilePath, { force: true });
      return;
    }
    await writeAtomic(agentsFilePath, next);
  }

  async function pull(): Promise<void> {
    await options.reactorServer.withSession(async (session) => {
      const response = await session.client.rules(session.accessToken);
      const record = asRecord(response) ?? {};
      version = typeof record.version === "string" ? record.version : null;
      rules = normalizeRules(record.rules);
    });
  }

  async function refresh(): Promise<void> {
    if (disposed || !active) return;
    await enqueue(async () => {
      try {
        await pull();
        await persist();
        await writeAgents();
      } catch (error) {
        // 离线/未登录/服务端故障：保留上一份已授权内容，不阻断启动。
        logger.warn(undefined, "服务端规则同步失败，保留上一份缓存", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  return {
    async start() {
      active = true;
      // 启动与登录成功都会调 start：只做一次加载/装定时器，后续只补一次拉取。
      if (started) {
        await refresh();
        return;
      }
      started = true;
      await loadStored();
      await writeAgents();
      await refresh();
      if (disposed || timer || refreshIntervalMs <= 0) return;
      timer = setInterval(() => {
        void refresh();
      }, refreshIntervalMs);
      timer.unref?.();
    },
    refresh,
    async clear() {
      active = false;
      rules = [];
      version = null;
      await enqueue(async () => {
        await rm(catalogPath, { force: true });
        await writeAgents();
      });
    },
    getRules: () => rules,
    dispose() {
      disposed = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
