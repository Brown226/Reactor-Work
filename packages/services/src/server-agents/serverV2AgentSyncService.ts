import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isServerAgentNameFileSafe,
  mapServerAgentPolicyMode,
  type ServerAgentDefinition,
  type ServerAgentPolicyMode,
  type ServerAgentSessionType,
  type SubAgentConfig,
} from "@zcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";
import type { ICredentialService } from "../credential/credential.js";
import { REACTOR_SERVER_CREDENTIAL_KEYS } from "../reactor-server/reactorServer.js";
import type {
  IServerV2ReactorServerService,
  ServerV2ResourceSession,
} from "../reactor-server/serverV2Contract.js";
import { ServerV2ReauthenticationRequiredError } from "../reactor-server/serverV2Contract.js";
import { ServerV2ApiError } from "../reactor-server/serverV2Client.js";
import { serializeSubagentMarkdown } from "../subagents/subagentMarkdown.js";
import {
  resolveServerAgentsRoot,
  type SubagentStorageOptions,
} from "../subagents/subagentStorage.js";
import { IServerAgentSyncService, type ServerAgentSyncResult } from "./serverAgentSync.js";

/**
 * Server-V2 专家同步适配器（尚未接入 node.ts）。
 *
 * V2 目录（`/api/v1/experts/catalog`、`/installed`）只给市场元信息与用户关系；
 * 真正可物化的 `prompt/preset/model_id/skills[].name` 必须逐条读 `/{uuid}/manifest`。
 * 目标集 = `installed && enabled`，落盘仍只写 `resolveServerAgentsRoot()` 下的 `<name>.md`，
 * 复用 `serializeSubagentMarkdown`，不新增第二套 markdown 格式。
 *
 * V2 没有 hot/uses/updatedAt/emoji：映射时填显式的 0/null 缺省，不伪造数据；
 * title 由服务端按 name_i18n 下发（中文展示名），缺字段时回退 name；
 * UUID 通过进程内稳定数字映射适配旧 UI 的 number id。
 */

const logger = createServiceLogger("serverV2AgentSync");

interface StableNumericIds {
  get(uuid: string): number;
  keyOf(id: number): string | undefined;
}

export function createStableNumericIds(): StableNumericIds {
  const byUuid = new Map<string, number>();
  const byId = new Map<number, string>();

  function hashUuid(uuid: string): number {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(uuid, "utf8")) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) & 0x7fffffff || 1;
  }

  return {
    get(uuid) {
      const existing = byUuid.get(uuid);
      if (existing !== undefined) return existing;
      let candidate = hashUuid(uuid);
      while (byId.has(candidate) && byId.get(candidate) !== uuid) {
        candidate = candidate >= 0x7fffffff ? 1 : candidate + 1;
      }
      byUuid.set(uuid, candidate);
      byId.set(candidate, uuid);
      return candidate;
    },
    keyOf(id) {
      return byId.get(id);
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asTrimmedString(value: unknown): string | null {
  const text = asString(value)?.trim();
  return text && text.length > 0 ? text : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function asPolicyMode(value: unknown): ServerAgentPolicyMode | null {
  return value === "readonly" || value === "balanced" || value === "trust" || value === "strict"
    ? value
    : null;
}

function asSessionType(value: unknown): ServerAgentSessionType | null {
  return value === "code" || value === "work" || value === "general" ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotLoggedInError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("尚未登录企业服务端");
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof ServerV2ReauthenticationRequiredError ||
    (error instanceof ServerV2ApiError && (error.status === 401 || error.status === 403))
  );
}

function emptyResult(catalog: readonly ServerAgentDefinition[]): ServerAgentSyncResult {
  return {
    changed: [],
    removed: [],
    names: [],
    catalog,
    errors: [],
    offline: false,
    authExpired: false,
    skippedNotLoggedIn: false,
  };
}

function skippedResult(catalog: readonly ServerAgentDefinition[]): ServerAgentSyncResult {
  return { ...emptyResult(catalog), skippedNotLoggedIn: true };
}

function failedResult(
  error: unknown,
  catalog: readonly ServerAgentDefinition[],
  context = "读取专家目录失败",
): ServerAgentSyncResult {
  const unauthorized = isAuthError(error);
  return {
    ...emptyResult(catalog),
    errors: [`${context}: ${errorMessage(error)}`],
    offline: !unauthorized,
    authExpired: unauthorized,
  };
}

/** 取 manifest 里的 skills[].name；兼容字符串条目但不接受其它形状。 */
function manifestSkillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    const name = typeof entry === "string" ? entry.trim() : asTrimmedString(asRecord(entry)?.name);
    if (name) names.push(name);
  }
  return names;
}

/** V2 `ExpertItem` + manifest → 旧 `ServerAgentDefinition`；非法 id/name 返回 null。 */
export function mapServerV2ExpertItem(
  raw: unknown,
  manifest: unknown,
  ids: StableNumericIds,
): ServerAgentDefinition | null {
  const item = asRecord(raw);
  if (!item) return null;
  const uuid = asTrimmedString(item.id);
  const name = asTrimmedString(item.name);
  if (!uuid || !name || !isServerAgentNameFileSafe(name)) return null;
  const state = asRecord(item.state) ?? {};
  const manifestRecord = asRecord(manifest);
  const preset = asRecord(manifestRecord?.preset) ?? asRecord(item.preset) ?? {};
  const description =
    asTrimmedString(item.description) ?? asTrimmedString(manifestRecord?.description);
  const prompt = asTrimmedString(manifestRecord?.prompt);
  return {
    id: ids.get(uuid),
    name,
    title: asTrimmedString(item.title) ?? name,
    description,
    emoji: null,
    avatarUrl: asTrimmedString(item.avatar),
    persona: prompt,
    provider: null,
    modelId: asTrimmedString(preset.model_id) ?? asTrimmedString(manifestRecord?.model_id),
    skills: manifestSkillNames(manifestRecord?.skills),
    tags: asStringList(item.tags),
    category: asTrimmedString(preset.category),
    official: preset.official === true,
    author: asTrimmedString(preset.author),
    publishedAt: asTrimmedString(preset.published_at),
    updatedAt: null,
    enabled: item.enabled !== false && state.enabled !== false,
    hot: 0,
    uses: 0,
    installed: state.installed === true,
    installEnabled: state.enabled !== false,
    favorited: state.favorited === true,
    sessionType: asSessionType(preset.session_type),
    policyMode: asPolicyMode(preset.policy_mode),
    thinkingLevel: asTrimmedString(preset.thinking_level),
    starters: asStringList(preset.starters),
  };
}

function buildAgentMarkdown(
  agent: ServerAgentDefinition,
  enterpriseProviderId: string | null,
): string {
  const reasoningLevel = agent.thinkingLevel?.trim();
  const modelSelection =
    enterpriseProviderId && agent.modelId
      ? {
          providerId: enterpriseProviderId,
          modelId: agent.modelId,
          ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
        }
      : undefined;
  if (!modelSelection && reasoningLevel) {
    logger.debug(undefined, "无模型的企业专家丢弃 thinkingLevel", { name: agent.name });
  }
  const permissionMode = mapServerAgentPolicyMode(agent.policyMode);
  const skills = agent.skills.length > 0 ? [...agent.skills] : undefined;
  const config: SubAgentConfig = {
    name: agent.name,
    description: agent.description?.trim() || agent.title || agent.name,
    systemPrompt: agent.persona ?? "",
    ...(skills ? { skills } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(modelSelection ? { modelSelection } : {}),
  };
  return serializeSubagentMarkdown(config);
}

function agentFilePath(root: string, name: string): string {
  return join(root, `${name}.md`);
}

async function removeObsoleteAgents(
  root: string,
  keepNames: ReadonlySet<string>,
): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const name = entry.name.slice(0, -".md".length);
    if (!isServerAgentNameFileSafe(name) || keepNames.has(name)) continue;
    await rm(join(root, entry.name), { force: true });
    removed.push(name);
  }
  return removed.sort((left, right) => left.localeCompare(right));
}

interface ParsedExpert {
  readonly definition: ServerAgentDefinition;
  readonly raw: Record<string, unknown>;
}

function parseExpertList(
  payload: unknown,
  ids: StableNumericIds,
  uuidByName: Map<string, string>,
): ParsedExpert[] {
  const record = asRecord(payload);
  const items = Array.isArray(record?.items) ? record.items : [];
  const parsed: ParsedExpert[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const definition = mapServerV2ExpertItem(raw, undefined, ids);
    if (!definition) continue;
    const uuid = asTrimmedString(asRecord(raw)?.id);
    if (uuid) uuidByName.set(definition.name, uuid);
    if (seen.has(definition.name)) continue;
    seen.add(definition.name);
    parsed.push({ definition, raw: asRecord(raw) ?? {} });
  }
  return parsed;
}

export function createServerV2AgentSyncService(options: {
  reactorServer: Pick<IServerV2ReactorServerService, "withSession">;
  credentials: Pick<ICredentialService, "load">;
  /** 协议拆分后按模型解析承载 provider；缺省回落到旧 providerId。 */
  getProviderForModel?: (modelId: string) => Promise<string | null>;
  storageOptions?: SubagentStorageOptions;
}): IServerAgentSyncService {
  const { reactorServer, credentials, storageOptions } = options;
  const ids = createStableNumericIds();
  const uuidByName = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  let lastCatalog: readonly ServerAgentDefinition[] = [];

  async function resolveEnterpriseProviderId(): Promise<string | null> {
    return credentials
      .load(REACTOR_SERVER_CREDENTIAL_KEYS.providerId)
      .catch(() => null)
      .then((value) => value?.trim() || null);
  }

  async function resolveAgentUuid(session: ServerV2ResourceSession, name: string): Promise<string> {
    const known = uuidByName.get(name);
    if (known) return known;
    parseExpertList(await session.client.expertCatalog(session.accessToken), ids, uuidByName);
    const resolved = uuidByName.get(name);
    if (!resolved) throw new Error(`专家不存在: ${name}`);
    return resolved;
  }

  async function runSync(session: ServerV2ResourceSession): Promise<ServerAgentSyncResult> {
    const [catalogPayload, installedPayload] = await Promise.all([
      session.client.expertCatalog(session.accessToken),
      session.client.installedExperts(session.accessToken),
    ]);
    const catalogEntries = parseExpertList(catalogPayload, ids, uuidByName);
    const installedEntries = parseExpertList(installedPayload, ids, uuidByName);
    const order: string[] = [];
    const byName = new Map<string, ServerAgentDefinition>();
    const rawByName = new Map<string, Record<string, unknown>>();
    for (const entry of catalogEntries) {
      order.push(entry.definition.name);
      byName.set(entry.definition.name, entry.definition);
      rawByName.set(entry.definition.name, entry.raw);
    }
    for (const entry of installedEntries) {
      if (!byName.has(entry.definition.name)) order.push(entry.definition.name);
      byName.set(entry.definition.name, entry.definition);
      rawByName.set(entry.definition.name, entry.raw);
    }

    const installedNames = new Set(installedEntries.map((entry) => entry.definition.name));
    const providerId = await resolveEnterpriseProviderId();
    const root = await resolveServerAgentsRoot(storageOptions);
    const errors: string[] = [];
    const changed: string[] = [];
    const keepNames = new Set<string>();
    let authExpired = false;
    const targetNames = order.filter((name) => {
      const definition = byName.get(name);
      return (
        definition !== undefined &&
        installedNames.has(name) &&
        definition.installed &&
        definition.enabled
      );
    });

    for (const name of targetNames) {
      // manifest 失败时保留上次成功写入的文件，避免瞬时网络故障把本地能力清空。
      keepNames.add(name);
      const uuid = uuidByName.get(name);
      if (!uuid) {
        errors.push(`专家 ${name} 缺少目录 id`);
        continue;
      }
      try {
        const manifest = await session.client.expertManifest(session.accessToken, uuid);
        const definition = mapServerV2ExpertItem(rawByName.get(name), manifest, ids);
        if (!definition) {
          errors.push(`专家 ${name} manifest 无法映射`);
          continue;
        }
        byName.set(name, definition);
        const providerForModel =
          definition.modelId && options.getProviderForModel
            ? await options.getProviderForModel(definition.modelId)
            : providerId;
        const content = buildAgentMarkdown(definition, providerForModel);
        const file = agentFilePath(root, name);
        const existing = await readFile(file, "utf-8").catch(() => null);
        if (existing !== content) {
          await mkdir(root, { recursive: true });
          await writeFile(file, content, "utf-8");
          changed.push(name);
        }
      } catch (error) {
        if (isAuthError(error)) authExpired = true;
        const previous = lastCatalog.find((entry) => entry.name === name);
        if (previous) byName.set(name, previous);
        errors.push(`专家 ${name} 同步失败: ${errorMessage(error)}`);
      }
    }
    changed.sort((left, right) => left.localeCompare(right));
    let removed: string[] = [];
    try {
      removed = await removeObsoleteAgents(root, keepNames);
    } catch (error) {
      errors.push(`清理过期专家文件失败: ${errorMessage(error)}`);
    }
    lastCatalog = order
      .map((name) => byName.get(name))
      .filter((entry): entry is ServerAgentDefinition => entry !== undefined);
    if (changed.length > 0 || removed.length > 0) {
      logger.debug(
        undefined,
        `server v2 agents synced changed=${changed.length} removed=${removed.length} total=${keepNames.size}`,
      );
    }
    return {
      changed,
      removed,
      names: [...keepNames].sort((left, right) => left.localeCompare(right)),
      catalog: lastCatalog,
      errors,
      offline: false,
      authExpired,
      skippedNotLoggedIn: false,
    };
  }

  async function runInstall(
    session: ServerV2ResourceSession,
    name: string,
  ): Promise<ServerAgentSyncResult> {
    const uuid = await resolveAgentUuid(session, name);
    await session.client.installExpert(session.accessToken, uuid);
    try {
      return await runSync(session);
    } catch (error) {
      return failedResult(error, lastCatalog, "安装后刷新专家目录失败");
    }
  }

  async function runUninstall(
    session: ServerV2ResourceSession,
    name: string,
  ): Promise<ServerAgentSyncResult> {
    const uuid = await resolveAgentUuid(session, name);
    try {
      await session.client.uninstallExpert(session.accessToken, uuid);
    } catch (error) {
      if (!(error instanceof ServerV2ApiError) || error.status !== 404) {
        throw new Error(`卸载失败（服务端未确认）: ${errorMessage(error)}`);
      }
    }
    const root = await resolveServerAgentsRoot(storageOptions);
    await rm(agentFilePath(root, name), { force: true });
    try {
      const result = await runSync(session);
      return {
        ...result,
        removed: [...new Set([...result.removed, name])].sort((left, right) =>
          left.localeCompare(right),
        ),
      };
    } catch (error) {
      return {
        ...emptyResult(lastCatalog),
        removed: [name],
        errors: [`卸载后刷新目录失败: ${errorMessage(error)}`],
      };
    }
  }

  async function runSetInstallEnabled(
    session: ServerV2ResourceSession,
    name: string,
    enabled: boolean,
  ): Promise<ServerAgentSyncResult> {
    const uuid = await resolveAgentUuid(session, name);
    if (enabled) await session.client.enableExpert(session.accessToken, uuid);
    else await session.client.disableExpert(session.accessToken, uuid);
    try {
      return await runSync(session);
    } catch (error) {
      return failedResult(error, lastCatalog, "启停后刷新专家目录失败");
    }
  }

  async function runClearLocal(): Promise<void> {
    const root = await resolveServerAgentsRoot(storageOptions);
    const removed = await removeObsoleteAgents(root, new Set());
    if (removed.length > 0) {
      logger.debug(undefined, "登出清空 server-agents", { count: removed.length });
    }
    uuidByName.clear();
    lastCatalog = [];
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  return {
    sync: () =>
      enqueue(async () => {
        try {
          return await reactorServer.withSession(runSync);
        } catch (error) {
          return isNotLoggedInError(error)
            ? skippedResult(lastCatalog)
            : failedResult(error, lastCatalog);
        }
      }),
    install: (name: string) =>
      enqueue(async () => {
        if (!isServerAgentNameFileSafe(name)) throw new Error(`非法专家名: ${name}`);
        try {
          return await reactorServer.withSession((session) => runInstall(session, name));
        } catch (error) {
          if (isNotLoggedInError(error)) throw new Error("未登录企业服务端，无法安装专家");
          throw error;
        }
      }),
    uninstall: (name: string) =>
      enqueue(async () => {
        if (!isServerAgentNameFileSafe(name)) throw new Error(`非法专家名: ${name}`);
        try {
          return await reactorServer.withSession((session) => runUninstall(session, name));
        } catch (error) {
          if (isNotLoggedInError(error)) {
            throw new Error("未登录企业服务端，无法卸载（本地只删会被下次同步写回）");
          }
          throw error;
        }
      }),
    setInstallEnabled: (name: string, enabled: boolean) =>
      enqueue(async () => {
        if (!isServerAgentNameFileSafe(name)) throw new Error(`非法专家名: ${name}`);
        try {
          return await reactorServer.withSession((session) =>
            runSetInstallEnabled(session, name, enabled),
          );
        } catch (error) {
          if (isNotLoggedInError(error)) throw new Error("未登录企业服务端，无法启停专家");
          throw error;
        }
      }),
    getCatalog: async () => lastCatalog,
    clearLocal: () => enqueue(runClearLocal),
  };
}
