import { isReactorServerManagedApiKey, REACTOR_SERVER_API_KEY_SENTINEL } from "@zcode/shared";
import type {
  ModelId,
  ProviderConfigObject,
  ProviderId,
  ProviderSettingsProviderView,
} from "@zcode/provider";

import type { IProviderSettingsService } from "../model-provider/providerFacadeServices.js";
import { buildGatewayModelConfig } from "./gatewayModelConfig.js";
import { REACTOR_SERVER_PROVIDER_NAME } from "./reactorServer.js";
import type { ReactorServerModelInfo } from "./reactorServerClient.js";
import { errorMessage } from "./serverV2Mapping.js";

interface ProviderLogger {
  warn(message: string, meta?: unknown): void;
}

type PersonalConfig = {
  readonly personalModelIds?: readonly string[] | null;
  readonly access?: { readonly apiKey?: unknown } | null;
  readonly api?: { readonly type?: string | null; readonly baseUrl?: string | null } | null;
};

export type ManagedProviderApiType =
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages";

const API_TYPE_ORDER: readonly ManagedProviderApiType[] = [
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
];

export function apiTypeForProtocol(protocol: string | null | undefined): ManagedProviderApiType {
  if (protocol === "openai_responses") return "openai-responses";
  if (protocol === "anthropic") return "anthropic-messages";
  return "openai-chat-completions";
}

function personalConfig(provider: ProviderSettingsProviderView | undefined): PersonalConfig | null {
  return (provider?.personalConfig as PersonalConfig | null | undefined) ?? null;
}

function providerModelIds(provider: ProviderSettingsProviderView | undefined): readonly string[] {
  return personalConfig(provider)?.personalModelIds ?? [];
}

function providerBaseUrl(provider: ProviderSettingsProviderView | undefined): string | undefined {
  const config = personalConfig(provider);
  const value = config?.api?.baseUrl ?? provider?.effectiveConfig?.api?.baseUrl;
  return typeof value === "string" ? value : undefined;
}

function providerApiType(provider: ProviderSettingsProviderView | undefined): string | undefined {
  const config = personalConfig(provider);
  const value = config?.api?.type ?? provider?.effectiveConfig?.api?.type;
  return typeof value === "string" ? value : undefined;
}

function isGatewayFamilyName(raw: string | null | undefined): boolean {
  const name = (raw ?? "").trim().toLocaleLowerCase();
  const base = REACTOR_SERVER_PROVIDER_NAME.trim().toLocaleLowerCase();
  return (
    name === base || (name.startsWith(`${base} `) && /^\d+$/.test(name.slice(base.length + 1)))
  );
}

export async function readManagedProviderEntry(
  providerSettings: IProviderSettingsService,
  providerId: string,
): Promise<{ providerId: string; config: ProviderConfigObject } | null> {
  const view = await providerSettings.getView({ includeHidden: true });
  const provider = view.providers.find((candidate) => String(candidate.providerId) === providerId);
  const config = provider?.personalConfig ?? provider?.effectiveConfig;
  if (!provider || !config) return null;
  return { providerId, config };
}

export async function isManagedProvider(
  providerSettings: IProviderSettingsService,
  providerId: string,
): Promise<boolean> {
  const entry = await readManagedProviderEntry(providerSettings, providerId);
  if (!entry) return false;
  const access = entry.config.access as { apiKey?: unknown } | undefined;
  return isReactorServerManagedApiKey(access?.apiKey);
}

export async function ensureManagedProvider(
  providerSettings: IProviderSettingsService,
  gatewayBaseUrl: string,
  apiType: ManagedProviderApiType,
  visibility: "visible" | "hidden",
  anchoredId: string | null,
  logger: ProviderLogger,
): Promise<string> {
  const view = await providerSettings.getView({ includeHidden: true });
  const mine = view.providers.filter((provider) => provider.personalConfig !== undefined);
  let existing = mine.find(
    (provider) =>
      providerBaseUrl(provider) === gatewayBaseUrl && providerApiType(provider) === apiType,
  );
  if (!existing) {
    const name = REACTOR_SERVER_PROVIDER_NAME.trim().toLocaleLowerCase();
    existing = mine.find(
      (provider) =>
        (provider.providerName ?? "").trim().toLocaleLowerCase() === name &&
        providerApiType(provider) === apiType &&
        isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey),
    );
  }
  if (!existing) {
    existing = mine.find(
      (provider) =>
        providerApiType(provider) === apiType &&
        isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey) &&
        isGatewayFamilyName(provider.providerName),
    );
  }

  const config: ProviderConfigObject = {
    group: "standard-personal",
    access: { type: "api-key", apiKey: REACTOR_SERVER_API_KEY_SENTINEL },
    api: { type: apiType, baseUrl: gatewayBaseUrl },
    visibility,
  };
  if (existing) {
    await providerSettings.savePersonalProviderOverlay(existing.providerId, config);
    return String(existing.providerId);
  }

  if (anchoredId && apiType === "openai-chat-completions") {
    try {
      await providerSettings.savePersonalProviderOverlay(anchoredId as ProviderId, config);
      return anchoredId;
    } catch (error) {
      logger.warn("凭据中的企业 provider 已不存在，改为重新创建", {
        anchoredId,
        error: errorMessage(error),
      });
    }
  }

  const created = await providerSettings.createPersonalProvider({
    providerName:
      apiType === "openai-chat-completions"
        ? REACTOR_SERVER_PROVIDER_NAME
        : `${REACTOR_SERVER_PROVIDER_NAME} ${API_TYPE_ORDER.indexOf(apiType) + 1}`,
  });
  await providerSettings.savePersonalProviderOverlay(created.providerId, config);
  return String(created.providerId);
}

export async function reconcileProviderModels(
  providerSettings: IProviderSettingsService,
  providerId: string,
  desiredModels: readonly ReactorServerModelInfo[],
  logger: ProviderLogger,
): Promise<void> {
  const desired = new Set(desiredModels.map((model) => model.id));
  const view = await providerSettings.getView({ includeHidden: true });
  const current = providerModelIds(
    view.providers.find((provider) => String(provider.providerId) === providerId),
  );
  const currentSet = new Set(current);

  for (const model of desiredModels) {
    if (currentSet.has(model.id)) {
      try {
        const latest = await providerSettings.getView({ includeHidden: true });
        await providerSettings.savePersonalModelDraft({
          providerId: providerId as ProviderId,
          originalModelId: model.id as ModelId,
          nextModelId: model.id as ModelId,
          personalConfig: buildGatewayModelConfig(model),
          basedOnRevision: latest.revision,
        });
      } catch (error) {
        logger.warn("刷新企业模型配置失败（不影响本轮其它模型）", {
          modelId: model.id,
          error: errorMessage(error),
        });
      }
      continue;
    }
    await providerSettings.addPersonalModel(
      providerId as ProviderId,
      model.id as ModelId,
      buildGatewayModelConfig(model),
      true,
    );
  }

  for (const modelId of current) {
    if (desired.has(modelId)) continue;
    await providerSettings.deletePersonalModel(providerId as ProviderId, modelId as ModelId);
  }
}

export interface EnterpriseProviderSyncResult {
  readonly primaryProviderId: string;
  readonly providerByModelId: ReadonlyMap<string, string>;
  readonly providerByApiType: ReadonlyMap<ManagedProviderApiType, string>;
}

export async function writeEnterpriseProviders(
  providerSettings: IProviderSettingsService,
  gatewayBaseUrl: string,
  models: readonly ReactorServerModelInfo[],
  anchoredId: string | null,
  logger: ProviderLogger,
): Promise<EnterpriseProviderSyncResult> {
  const grouped = new Map<ManagedProviderApiType, ReactorServerModelInfo[]>();
  for (const model of models) {
    const apiType = apiTypeForProtocol(model.protocol);
    const bucket = grouped.get(apiType) ?? [];
    bucket.push(model);
    grouped.set(apiType, bucket);
  }

  const providerByApiType = new Map<ManagedProviderApiType, string>();
  for (const apiType of API_TYPE_ORDER) {
    const bucket = grouped.get(apiType) ?? [];
    if (bucket.length === 0 && apiType !== "openai-chat-completions") continue;
    const providerId = await ensureManagedProvider(
      providerSettings,
      gatewayBaseUrl,
      apiType,
      bucket.length > 0 ? "visible" : "hidden",
      anchoredId,
      logger,
    );
    await reconcileProviderModels(providerSettings, providerId, bucket, logger);
    providerByApiType.set(apiType, providerId);
  }

  // 旧版本只建一个 chat provider；协议拆分后把同一 gateway 上不再使用的
  // managed provider 清空并隐藏，避免同一模型出现在两个 provider 里。
  const view = await providerSettings.getView({ includeHidden: true });
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    if (providerBaseUrl(provider) !== gatewayBaseUrl) continue;
    const apiType = providerApiType(provider) as ManagedProviderApiType | undefined;
    if (apiType && providerByApiType.has(apiType)) continue;
    await reconcileProviderModels(providerSettings, String(provider.providerId), [], logger);
  }

  const providerByModelId = new Map<string, string>();
  for (const [apiType, bucket] of grouped) {
    const providerId = providerByApiType.get(apiType);
    if (!providerId) continue;
    for (const model of bucket) providerByModelId.set(model.id, providerId);
  }
  const primaryProviderId =
    providerByApiType.get("openai-chat-completions") ??
    [...providerByApiType.values()][0] ??
    (await ensureManagedProvider(
      providerSettings,
      gatewayBaseUrl,
      "openai-chat-completions",
      "hidden",
      anchoredId,
      logger,
    ));
  return { primaryProviderId, providerByModelId, providerByApiType };
}

export async function readManagedModelIds(
  providerSettings: IProviderSettingsService,
): Promise<readonly string[]> {
  const view = await providerSettings.getView({ includeHidden: true });
  const ids: string[] = [];
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    // 只收会话模型：provider 里现在也躺着 image/video/embedding/rerank（给设置页
    // 分区管理用），它们进对话模型下拉只会让用户选到"一发 400"的条目。
    // kind 缺省按 text 处理，兼容这次改动之前写入的配置。
    for (const model of provider.models) {
      // 候选视图把模型配置放在 effectiveConfig 上（没有 config 字段）。
      const kind = String(
        (model.effectiveConfig as { kind?: unknown } | undefined)?.kind ?? "text",
      )
        .trim()
        .toLowerCase();
      if (kind === "text" || kind === "chat") ids.push(String(model.modelId));
    }
  }
  return ids;
}

/** Reactor：全部托管 provider（网关 + 各直连）的 providerId，供登出清理直连密钥。 */
export async function listManagedProviderIds(
  providerSettings: IProviderSettingsService,
): Promise<string[]> {
  const view = await providerSettings.getView({ includeHidden: true });
  const ids: string[] = [];
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    ids.push(String(provider.providerId));
  }
  return ids;
}

export async function resolveManagedProviderForModel(
  providerSettings: IProviderSettingsService,
  modelId: string,
): Promise<string | null> {
  const id = modelId.trim();
  if (!id) return null;
  const view = await providerSettings.getView({ includeHidden: true });
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    const models = provider.personalConfig as { personalModelIds?: unknown } | undefined;
    if (Array.isArray(models?.personalModelIds) && models.personalModelIds.includes(id)) {
      return String(provider.providerId);
    }
  }
  return null;
}

export async function clearEnterpriseProviderModels(
  providerSettings: IProviderSettingsService,
  logger: ProviderLogger,
): Promise<void> {
  const view = await providerSettings.getView({ includeHidden: true });
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    await reconcileProviderModels(providerSettings, String(provider.providerId), [], logger);
  }
}

// ── Reactor：直连模式（对齐旧版 reactorServerService 的 direct 语义）──────────────
// 表面由服务端统一管控，实际每个客户端按用户自己的出口 IP 直连上游——
// 用于内网本地部署上游并发受限（如并发上限 4）时避免网关集中打满。

export function directApiKeyCredentialKey(providerId: string): string {
  return `reactor:v2:directApiKey:${providerId}`;
}

/** 直连 provider 显示名：优先管理台供应商名；老网关不下发时退「基名 · 地址末段」。 */
export function directProviderName(baseUrl: string, providerName?: string | null): string {
  if (typeof providerName === "string" && providerName.trim()) return providerName.trim();
  try {
    const parsed = new URL(baseUrl);
    const segments = parsed.pathname
      .split("/")
      .filter(Boolean)
      .filter((segment) => !/^v\d+$/i.test(segment));
    const tail = segments[segments.length - 1] ?? parsed.host;
    return `${REACTOR_SERVER_PROVIDER_NAME} · ${tail}`;
  } catch {
    // 非法 URL 不该阻断同步：退回基名，最坏情况仍是撞名由 claim 兜底
    return REACTOR_SERVER_PROVIDER_NAME;
  }
}

/**
 * 为直连地址分配一个绝不与现有 provider 冲突的显示名（旧版 claimDirectProviderName 同款）。
 * 唯一性口径 `toLocaleLowerCase`，与 ProviderConfigService 的唯一性校验一致；
 * 该地址自己的 provider 不计入占用（复用场景允许保留原名）。
 */
export async function claimDirectProviderName(
  providerSettings: IProviderSettingsService,
  baseUrl: string,
  reserved: ReadonlySet<string>,
  providerName?: string | null,
): Promise<string> {
  const normalize = (value: string | null | undefined): string =>
    (value ?? "").trim().toLocaleLowerCase();
  const view = await providerSettings.getView({ includeHidden: true });
  const selfIds = new Set<string>(
    view.providers
      .filter(
        (provider) =>
          provider.personalConfig !== undefined && providerBaseUrl(provider) === baseUrl,
      )
      .map((provider) => String(provider.providerId)),
  );
  const taken = new Set<string>(reserved);
  for (const provider of view.providers) {
    if (selfIds.has(String(provider.providerId))) continue;
    const name = normalize(provider.providerName);
    if (name) taken.add(name);
  }
  const short = directProviderName(baseUrl, providerName);
  if (!taken.has(normalize(short))) return short;
  let host = short;
  try {
    host = `${short} · ${new URL(baseUrl).host}`;
  } catch {
    host = `${short} · ${baseUrl}`;
  }
  if (!taken.has(normalize(host))) return host;
  for (let index = 2; ; index += 1) {
    const candidate = `${host} ${index}`;
    if (!taken.has(normalize(candidate))) return candidate;
  }
}

/** 创建或复用直连 provider：哨兵 apiKey 做托管标记，baseUrl 为直连上游地址。 */
export async function ensureDirectProvider(
  providerSettings: IProviderSettingsService,
  baseUrl: string,
  apiType: ManagedProviderApiType,
  name: string,
  logger: ProviderLogger,
): Promise<string> {
  const view = await providerSettings.getView({ includeHidden: true });
  const mine = view.providers.filter((provider) => provider.personalConfig !== undefined);
  const existing = mine.find(
    (provider) =>
      providerBaseUrl(provider) === baseUrl &&
      providerApiType(provider) === apiType &&
      isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey),
  );
  const config: ProviderConfigObject = {
    group: "standard-personal",
    access: { type: "api-key", apiKey: REACTOR_SERVER_API_KEY_SENTINEL },
    api: { type: apiType, baseUrl },
    visibility: "visible",
  };
  if (existing) {
    await providerSettings.savePersonalProviderOverlay(existing.providerId, config);
    return String(existing.providerId);
  }
  const created = await providerSettings.createPersonalProvider({ providerName: name });
  await providerSettings.savePersonalProviderOverlay(created.providerId, config);
  logger.warn?.(`直连 provider 已创建: ${name} → ${baseUrl}`);
  return String(created.providerId);
}

/**
 * 回收不再直连的 provider 模型（旧版 pruneStaleDirectProviders 同款）：
 * 只清模型不删 provider——删 provider 会级联丢配置；清空后下拉里自然消失。
 * activeKeys 是 `baseUrl::apiType` 复合键集合（直连 provider 按协议族拆分）。
 */
export async function pruneStaleDirectProviders(
  providerSettings: IProviderSettingsService,
  gatewayBaseUrl: string,
  activeKeys: ReadonlySet<string>,
  logger: ProviderLogger,
): Promise<void> {
  const view = await providerSettings.getView({ includeHidden: true });
  for (const provider of view.providers) {
    if (provider.personalConfig === undefined) continue;
    if (!isReactorServerManagedApiKey(personalConfig(provider)?.access?.apiKey)) continue;
    const baseUrl = providerBaseUrl(provider);
    if (!baseUrl || baseUrl === gatewayBaseUrl) continue;
    const apiType = providerApiType(provider) ?? "openai-chat-completions";
    if (activeKeys.has(`${baseUrl}::${apiType}`)) continue;
    const staleModels = providerModelIds(provider);
    for (const modelId of staleModels) {
      await providerSettings.deletePersonalModel(
        provider.providerId as ProviderId,
        modelId as ModelId,
      );
    }
    if (staleModels.length > 0) {
      logger.warn(`已回收不再直连的企业 provider 模型: ${baseUrl} (${staleModels.length} 个)`);
    }
  }
}
