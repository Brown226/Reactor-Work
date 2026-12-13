import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type {
  KnowledgeCatalogModel,
  KnowledgeModelCatalog,
  KnowledgeRuntimeModelConfig,
  LocalKnowledgeModelEntry,
} from "@zcode/shared";
import { LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY, parseLocalKnowledgeModels } from "@zcode/shared";

import type { ICredentialService } from "../credential/credential.js";
import type { ReactorServerModelInfo } from "./reactorServerClient.js";
import type {
  ServerV2Client,
  ServerV2Model,
  ServerV2ModelCatalog,
  ServerV2User,
} from "./serverV2Client.js";
import type { ReactorMyQuota } from "./reactorServerP4Endpoints.js";
import type { ReactorServerUserInfo } from "./reactorServer.js";
import type { AuditBatchResponse } from "./auditContract.js";
import { SERVER_V2_CREDENTIAL_KEYS } from "./serverV2Contract.js";
import { ServerV2ApiError } from "./serverV2Client.js";
import { ServerV2OAuthError } from "./serverV2Auth.js";

export interface StoredTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: number;
  readonly tokenType: string;
  readonly scope: string;
  readonly grantId?: string;
}

export interface StoredModelApiKey {
  readonly id: string;
  readonly apiKey: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly expiresAt: string;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizeServerUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Server-V2 地址不能为空");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    return new URL(withScheme).toString().replace(/\/+$/, "");
  } catch {
    throw new Error(`Server-V2 地址无法解析：${value}`);
  }
}

/** Server-V2 `/api/v1/models` 的分页上限（服务端 resource.PageParams 默认 100）。 */
const SERVER_V2_MODEL_PAGE_SIZE = 100;

/** 非秘密知识库模型投影；API Key 仍只存 modelApiKey。 */
export const SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY = "reactor:v2:knowledgeModels";

/**
 * 把本地模型条目转成目录条目。
 *
 * `id` 与 `model` 都用用户填的模型 ID：sidecar 的注册表主键是 name，
 * 但下拉展示与调用都用 model，这里保持与服务端条目一致的形状。
 * 条目自带 baseUrl/apiKey，因为本地模型可能和服务端网关不是同一个端点。
 */
function localEntriesToCatalogModels(
  entries: readonly LocalKnowledgeModelEntry[],
): KnowledgeCatalogModel[] {
  return entries.map((entry) => ({
    id: entry.model,
    model: entry.model,
    displayName: entry.name,
    kind: entry.kind,
    ...(entry.dimension ? { dimension: entry.dimension } : {}),
    baseUrl: entry.baseUrl,
    apiKey: entry.apiKey,
    source: "local" as const,
  }));
}

export async function fetchAllServerV2Models(
  client: ServerV2Client,
  accessToken: string,
): Promise<ServerV2ModelCatalog> {
  // Server-V2 的 /api/v1/models 走 resource.PageParams，page_size 上限是 100；
  // 之前这里请求 200，服务端直接 400「page_size 无效」，整次模型目录同步失败，
  // 桌面端表现为"服务端暂未下发可用的对话模型"。
  const first = await client.models(accessToken, { page: 1, pageSize: SERVER_V2_MODEL_PAGE_SIZE });
  const allModels = [...first.models];
  const pageSize = first.page_size > 0 ? first.page_size : SERVER_V2_MODEL_PAGE_SIZE;
  const maxPages = Math.max(1, Math.ceil(first.total_count / pageSize));
  for (let page = 2; page <= maxPages && allModels.length < first.total_count; page += 1) {
    const next = await client.models(accessToken, { page, pageSize });
    if (next.models.length === 0) break;
    allModels.push(...next.models);
  }
  return { ...first, models: allModels };
}

export function readJwtExpiryMs(token: string): number {
  try {
    const payload = token.split(".")[1];
    if (!payload) return 0;
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof json.exp === "number" ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function parseStoredTokens(raw: string | null): StoredTokens | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredTokens>;
    if (
      typeof value.accessToken !== "string" ||
      typeof value.refreshToken !== "string" ||
      typeof value.accessExpiresAt !== "number"
    ) {
      return null;
    }
    return {
      accessToken: value.accessToken,
      refreshToken: value.refreshToken,
      accessExpiresAt: value.accessExpiresAt,
      tokenType: typeof value.tokenType === "string" ? value.tokenType : "Bearer",
      scope: typeof value.scope === "string" ? value.scope : "",
      ...(typeof value.grantId === "string" ? { grantId: value.grantId } : {}),
    };
  } catch {
    return null;
  }
}

export function parseStoredUser(raw: string | null): ReactorServerUserInfo | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ReactorServerUserInfo>;
    if (typeof value.uid !== "string" || typeof value.name !== "string") return null;
    return {
      uid: value.uid,
      name: value.name,
      email: typeof value.email === "string" ? value.email : "",
      role: typeof value.role === "string" ? value.role : "user",
      deptId:
        typeof value.deptId === "number" || typeof value.deptId === "string" ? value.deptId : null,
      deptPath: typeof value.deptPath === "string" ? value.deptPath : null,
      mustChangePassword: value.mustChangePassword === true,
      // 本地缓存也要带上：丢了会让账户页从内联改密退回「前往网页修改密码」。
      ...(typeof value.hasPassword === "boolean" ? { hasPassword: value.hasPassword } : {}),
      ...(typeof value.loginName === "string" && value.loginName
        ? { loginName: value.loginName }
        : {}),
    };
  } catch {
    return null;
  }
}

export function parseStoredModelApiKey(raw: string | null): StoredModelApiKey | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredModelApiKey>;
    if (
      typeof value.id !== "string" ||
      typeof value.apiKey !== "string" ||
      typeof value.expiresAt !== "string"
    ) {
      return null;
    }
    return {
      id: value.id,
      apiKey: value.apiKey,
      name: typeof value.name === "string" ? value.name : "睿核智伴 Desktop",
      scopes: Array.isArray(value.scopes)
        ? value.scopes.filter((item): item is string => typeof item === "string")
        : ["model:invoke"],
      expiresAt: value.expiresAt,
    };
  } catch {
    return null;
  }
}

export function toUserInfo(user: ServerV2User): ReactorServerUserInfo {
  // V2 用 group 代替旧 department：取第一个分组做「部门」展示。
  // deptId 保留服务端 UUID 原值（旧服务端给数字 id），没有分组时如实为 null。
  const group = user.groups?.find((item) => item.name.trim().length > 0) ?? null;
  return {
    uid: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    deptId: group?.id ?? null,
    deptPath: group?.name.trim() ?? null,
    mustChangePassword: user["must_change_password"] === true,
    // 老服务端不下发：保持 undefined，UI 据此回落到网页改密。
    ...(typeof user.has_password === "boolean" ? { hasPassword: user.has_password } : {}),
    // 同理，老服务端不下发 login_name：保持 undefined，展示侧回落姓名。
    ...(user.login_name?.trim() ? { loginName: user.login_name.trim() } : {}),
  };
}

/** 服务端 /desktop/quota/me 的回执归一化：缺字段按「无数据」处理，不伪造百分比。 */
export function normalizeMyQuota(value: unknown): ReactorMyQuota | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const items = Array.isArray(record.items)
    ? record.items
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => ({
          scopeType:
            item.scopeType === "org"
              ? ("org" as const)
              : item.scopeType === "dept"
                ? ("dept" as const)
                : ("user" as const),
          scopeId: typeof item.scopeId === "string" ? item.scopeId : null,
          limitTokens: typeof item.limitTokens === "number" ? item.limitTokens : null,
          limitCost: typeof item.limitCost === "number" ? item.limitCost : null,
          usedTokens: typeof item.usedTokens === "number" ? item.usedTokens : 0,
          usedCost: typeof item.usedCost === "number" ? item.usedCost : 0,
          tokenPercent: typeof item.tokenPercent === "number" ? item.tokenPercent : null,
          costPercent: typeof item.costPercent === "number" ? item.costPercent : null,
          alertThresholds: Array.isArray(item.alertThresholds)
            ? item.alertThresholds.filter((n): n is number => typeof n === "number")
            : [],
          action: item.action === "block" ? ("block" as const) : ("warn" as const),
          exceeded: item.exceeded === true,
        }))
    : [];
  return {
    period: typeof record.period === "string" ? record.period : "",
    items,
    blocked: record.blocked === true,
  };
}

export function isUnauthorized(error: unknown): boolean {
  return (
    (error instanceof ServerV2ApiError && error.status === 401) ||
    (error instanceof ServerV2OAuthError && error.code === "invalid_grant")
  );
}

function isChatKind(value: unknown): boolean {
  if (typeof value !== "string") return true;
  const kind = value.trim().toLowerCase();
  return kind === "" || kind === "text" || kind === "chat";
}

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function stringArrayOrNull(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const items = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim());
  return items.length > 0 ? [...new Set(items)] : null;
}

export function mapCatalogModel(model: ServerV2Model): ReactorServerModelInfo | null {
  // 2026-12-13：不再只收会话模型。服务端 `kind` 有 text/image/video/embedding/
  // rerank 五类，模型设置页要能按类型分区管理，所以全部映射出来，类型带在
  // `modelType` 上；agent 侧的会话模型清单由 readManagedModelIds 过滤。
  const id = model.model?.trim() || model.id?.trim() || "";
  if (!id) return null;
  const rawKind = typeof model.kind === "string" ? model.kind.trim().toLowerCase() : "";
  const modelType = rawKind || "text";
  const raw = model as unknown as Record<string, unknown>;
  return {
    id,
    modelType,
    protocol: typeof model.protocol === "string" ? model.protocol : null,
    displayName: typeof model.display_name === "string" ? model.display_name : null,
    contextWindow: positiveIntOrNull(model.context_window_tokens),
    maxOutputTokens: positiveIntOrNull(model.max_output_tokens),
    supportsTools: raw.supports_tools === true,
    supportsReasoning: model.supports_reasoning === true,
    supportsVision: model.supports_vision === true,
    supportsVideo: raw.supports_video === true,
    supportsAudio: raw.supports_audio === true,
    supportsPdf: raw.supports_pdf === true,
    supportsJsonSchemaOutput:
      raw.supports_json_schema_output === true || raw.supports_json_schema === true,
    supportsNativeWebSearch: raw.supports_native_web_search === true,
    supportsMidConversationSystem: raw.supports_mid_conversation_system === true,
    reasoningLevels: stringArrayOrNull(raw.reasoning_levels),
    reasoningMap: typeof raw.reasoning_map === "string" ? raw.reasoning_map : null,
    // Reactor：直连模式——仅服务端开启 direct_enabled 的会话模型非空；
    // 桌面端按 direct_base_url 分组建直连 provider，出口 IP 为用户本机。
    directBaseUrl:
      typeof raw.direct_base_url === "string" && raw.direct_base_url ? raw.direct_base_url : null,
    directApiKey:
      typeof raw.direct_api_key === "string" && raw.direct_api_key ? raw.direct_api_key : null,
    providerName:
      typeof raw.provider_name === "string" && raw.provider_name ? raw.provider_name : null,
  };
}

function isKnowledgeKind(value: unknown): value is KnowledgeCatalogModel["kind"] {
  return value === "embedding" || value === "rerank" || value === "chat";
}

/**
 * 把服务端模型映射成知识库目录条目。
 *
 * `text` 类模型映射成 `chat`：知识库的问答与文档摘要需要它，
 * 库设置里的「解析摘要模型」直接从这里选，不再显示「未配置」。
 */
export function mapKnowledgeCatalogModel(model: ServerV2Model): KnowledgeCatalogModel | null {
  const rawKind = typeof model.kind === "string" ? model.kind.trim().toLowerCase() : "";
  const kind: KnowledgeCatalogModel["kind"] | "" =
    rawKind === "text" ? "chat" : isKnowledgeKind(rawKind) ? rawKind : "";
  if (!kind) return null;
  const id = model.model?.trim() || model.id?.trim() || "";
  if (!id) return null;
  const entry: KnowledgeCatalogModel = {
    id,
    model: id,
    displayName: model.display_name?.trim() || id,
    kind,
    ...(kind === "embedding" && positiveIntOrNull(model.embedding_config?.dimension)
      ? { dimension: positiveIntOrNull(model.embedding_config?.dimension) as number }
      : {}),
  };
  return entry;
}

export function buildKnowledgeModelCatalog(
  models: readonly ServerV2Model[],
  gatewayBaseUrl: string,
): KnowledgeModelCatalog {
  const knowledgeModels: KnowledgeCatalogModel[] = [];
  for (const model of models) {
    const mapped = mapKnowledgeCatalogModel(model);
    if (mapped) knowledgeModels.push(mapped);
  }
  return {
    version: 1,
    gatewayBaseUrl,
    models: knowledgeModels,
  };
}

function parseKnowledgeCatalogModel(value: unknown): KnowledgeCatalogModel | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const kind = raw.kind;
  const id = typeof raw.model === "string" ? raw.model.trim() : "";
  if (!id || !isKnowledgeKind(kind)) return null;
  return {
    id,
    model: id,
    displayName:
      typeof raw.displayName === "string" && raw.displayName.trim() ? raw.displayName.trim() : id,
    kind,
    ...(kind === "embedding" && positiveIntOrNull(raw.dimension)
      ? { dimension: positiveIntOrNull(raw.dimension) as number }
      : {}),
  };
}

export function parseKnowledgeModelCatalog(raw: string | null): KnowledgeModelCatalog | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KnowledgeModelCatalog>;
    if (value.version !== 1 || typeof value.gatewayBaseUrl !== "string") return null;
    if (!Array.isArray(value.models)) return null;
    const models = value.models
      .map(parseKnowledgeCatalogModel)
      .filter((entry): entry is KnowledgeCatalogModel => entry !== null);
    return {
      version: 1,
      gatewayBaseUrl: value.gatewayBaseUrl,
      models,
    };
  } catch {
    return null;
  }
}

/**
 * 判断网关地址是不是「拼错了」。
 *
 * 背景（2026-12-13）：`resolveGatewayBaseUrl` 会把 `model_gateway.base_url`
 * 当相对路径 relative 到 serverUrl 上。本地开发时 serverUrl 就是 renderer 的
 * dev server（如 `http://127.0.0.1:5173`），于是知识库拿到一个**前端端口**当
 * 模型网关，所有生成能力（图谱抽取、摘要、Wiki）都在 `ECONNREFUSED` 上静默
 * 回落成启发式，界面上只表现为「实体类型永远是 concept」。
 *
 * 判据很保守，只否掉「回环地址 + 与后端同址 + 没有 /v1」这一种：
 * 正规网关经 `deriveGatewayBaseUrl` 一定会带 `/v1`；把 5173/5174 这类前端端口
 * 当网关的一定缺 `/v1`。真实本地部署（`127.0.0.1:8790/v1`）不受影响。
 */
export function looksLikeRendererDevUrl(baseUrl: string, serverUrl: string): boolean {
  try {
    const gateway = new URL(baseUrl);
    const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(gateway.hostname);
    if (!loopback) return false;
    const path = gateway.pathname.replace(/\/+$/, "");
    if (path.endsWith("/v1")) return false;
    if (!serverUrl.trim()) return true;
    const server = new URL(serverUrl);
    return gateway.host === server.host;
  } catch {
    return false;
  }
}

/**
 * 组装下发给 sidecar 的知识库模型配置。
 *
 * 优先级（2026-12-04）：**本地手工配置在前，服务端下发在后**。
 * 用户没登录、服务端没配模型时，本地配置依然要能用 —— 早先只读服务端目录，
 * 未登录时整份返回 null，sidecar 就只剩环境变量，设置页显示「未配置」。
 *
 * 同名模型以本地为准：本地是用户显式选择，且带自己的端点与密钥。
 */
/**
 * 从本地 provider 配置里挑出 embedding / rerank 模型，投影成知识库条目。
 *
 * 2026-12-13：模型设置页现在按「对话 / 图像 / 视频 / 向量 / 重排序」分区，
 * 用户在「向量模型」「重排序模型」里配的东西必须能到知识库，否则那两块只是摆设。
 *
 * 为什么读配置文件而不是走 provider 服务：`loadServerV2KnowledgeModelConfig`
 * 手里只有 credential service，主进程没有注入 provider facade；而知识库只需要
 * 「模型名 + 端点 + 密钥」，配置文件是这两个字段的唯一真源。
 * 读不到、解析失败一律静默返回空数组 —— 知识库不能因为这一步挂掉。
 */
async function readProviderKnowledgeModels(): Promise<KnowledgeCatalogModel[]> {
  interface ProviderRule {
    readonly providerId?: string;
    readonly config?: {
      /** 索引签名：不同认证方式把密钥放在不同字段名里（apiKey / token / accessToken …）。 */
      readonly access?: { readonly apiKey?: unknown; readonly [field: string]: unknown };
      readonly api?: { readonly baseUrl?: unknown };
      readonly personalModelIds?: readonly unknown[];
    };
  }
  interface ModelRule {
    readonly providerId?: string;
    readonly modelId?: string;
    readonly config?: {
      readonly kind?: unknown;
      readonly properties?: {
        readonly dimension?: unknown;
        readonly inputFormat?: { readonly supportsImage?: unknown };
      };
    };
  }
  try {
    // 品牌重命名后配置根从 `~/.zcode` 迁到了 `~/.reactor`（`settingService` 写的是
    // `~/.reactor/v2/setting.json`）。两个都试：新版在前，老路径留作退路。
    const home = homedir();
    let raw: string | null = null;
    for (const dir of [".reactor", ".zcode"]) {
      try {
        raw = await readFile(join(home, dir, "v2", "provider_config.json"), "utf8");
        break;
      } catch {
        // 换下一个候选目录
      }
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      config?: {
        providerConfigRules?: { providerRules?: readonly ProviderRule[] };
        modelConfigRules?: {
          providerModelRules?: readonly ModelRule[];
          manualProviderModelRules?: readonly ModelRule[];
        };
      };
    };
    const providerRules = parsed.config?.providerConfigRules?.providerRules ?? [];
    const modelRules = [
      ...(parsed.config?.modelConfigRules?.providerModelRules ?? []),
      ...(parsed.config?.modelConfigRules?.manualProviderModelRules ?? []),
    ];
    const endpoints = new Map<string, { baseUrl: string; apiKey: string }>();
    for (const rule of providerRules) {
      const providerId = rule.providerId?.trim();
      if (!providerId) continue;
      const rawBaseUrl = rule.config?.api?.baseUrl;
      const access = rule.config?.access;
      // 不看 `access.type`：oauth / 浏览器登录 / coding-plan 最终都是同一个
      // `Authorization: Bearer <token>`，只是字段名不同。按字段名兜底取第一个非空值，
      // 让服务端下发的模型和本地供应商走同一套判定。
      const apiKey = ["apiKey", "api_key", "token", "accessToken", "key"]
        .map((field) => (access ? access[field] : undefined))
        .find((value): value is string => typeof value === "string" && value.trim() !== "")
        ?.trim() ?? "";
      endpoints.set(providerId, {
        baseUrl: typeof rawBaseUrl === "string" ? rawBaseUrl.trim() : "",
        apiKey,
      });
    }
    const models: KnowledgeCatalogModel[] = [];
    const seen = new Set<string>();
    for (const rule of modelRules) {
      const kind = String(rule.config?.kind ?? "").trim().toLowerCase();
      if (kind !== "embedding" && kind !== "rerank" && kind !== "text" && kind !== "chat") {
        continue;
      }
      // provider 侧把对话模型标成 text，知识库侧统一叫 chat：两套命名只在这里对齐。
      const catalogKind: KnowledgeCatalogModel["kind"] =
        kind === "text" || kind === "chat" ? "chat" : kind;
      const modelId = rule.modelId?.trim();
      const providerId = rule.providerId?.trim();
      if (!modelId || !providerId) continue;
      const dedupeKey = `${catalogKind}:${modelId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const endpoint = endpoints.get(providerId);
      // 维度只对 embedding 有意义：模型设置里填的值要一路带到 sidecar，
      // 否则那边只能退回"按实际返回猜"，配置项就白填了。
      const rawDimension = Number(rule.config?.properties?.dimension);
      // 视觉能力同样只对 chat 有意义，但 OCR 下拉要靠它筛，所以必须带过去。
      const supportsImage = rule.config?.properties?.inputFormat?.supportsImage === true;
      models.push({
        id: `provider:${providerId}:${modelId}`,
        model: modelId,
        displayName: modelId,
        kind: catalogKind,
        ...(catalogKind === "embedding" && Number.isFinite(rawDimension) && rawDimension > 0
          ? { dimension: rawDimension }
          : {}),
        ...(catalogKind === "chat" && supportsImage ? { supportsImage: true } : {}),
        ...(endpoint?.baseUrl ? { baseUrl: endpoint.baseUrl } : {}),
        ...(endpoint?.apiKey ? { apiKey: endpoint.apiKey } : {}),
        source: "local",
      });
    }
    return models;
  } catch {
    return [];
  }
}

export async function loadServerV2KnowledgeModelConfig(
  credentials: ICredentialService,
): Promise<KnowledgeRuntimeModelConfig | null> {
  const [gatewayRaw, keyRaw, catalogRaw, localRaw, serverUrlRaw, providerModels] =
    await Promise.all([
      credentials.load(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl).catch(() => null),
      credentials.load(SERVER_V2_CREDENTIAL_KEYS.modelApiKey).catch(() => null),
      credentials.load(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY).catch(() => null),
      credentials.load(LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY).catch(() => null),
      credentials.load(SERVER_V2_CREDENTIAL_KEYS.serverUrl).catch(() => null),
      readProviderKnowledgeModels(),
    ]);
  const catalog = parseKnowledgeModelCatalog(catalogRaw);
  const key = parseStoredModelApiKey(keyRaw);
  const localModels = [
    ...localEntriesToCatalogModels(parseLocalKnowledgeModels(localRaw)),
    ...providerModels,
  ];

  const serverModels = catalog?.models ?? [];
  // 本地条目自带端点与密钥，不依赖服务端的网关地址；因此即使 catalog/key
  // 都没有（未登录），只要本地配了模型也要下发。
  if (localModels.length === 0 && (!catalog || !key?.apiKey)) return null;

  const rawBaseUrl = catalog?.gatewayBaseUrl || gatewayRaw?.trim() || "";
  // 拼错的网关地址不能下发：它会让 sidecar 里每一张「没有自带端点」的服务端
  // 条目都指向一个死端口。此时只保留自带端点的本地条目。
  const gatewayUsable =
    Boolean(rawBaseUrl) && !looksLikeRendererDevUrl(rawBaseUrl, serverUrlRaw ?? "");

  // 同名去重：本地在前，setdefault 语义——服务端同名条目不再重复下发。
  const seen = new Set<string>();
  const merged: KnowledgeCatalogModel[] = [];
  for (const model of [...localModels, ...serverModels]) {
    if (!gatewayUsable && !model.baseUrl) continue;
    const dedupeKey = `${model.kind}:${model.model}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    merged.push(model);
  }

  return {
    baseUrl: gatewayUsable ? rawBaseUrl : "",
    apiKey: key?.apiKey ?? "",
    embeddingModels: merged.filter((model) => model.kind === "embedding"),
    rerankModels: merged.filter((model) => model.kind === "rerank"),
    chatModels: merged.filter((model) => model.kind === "chat"),
  };
}

export function resolveGatewayBaseUrl(
  catalog: ServerV2ModelCatalog,
  serverUrl: string,
): string | null {
  const raw = catalog.model_gateway?.base_url?.trim();
  if (!raw) return null;
  try {
    const resolved = new URL(raw, `${serverUrl.replace(/\/+$/, "")}/`);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function normalizeAuditResponse(payload: Record<string, unknown>): AuditBatchResponse {
  const rejected = Array.isArray(payload.rejected)
    ? payload.rejected
        .filter(
          (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
        )
        .map((entry) => ({
          eventId: typeof entry.eventId === "string" ? entry.eventId : "(missing)",
          reason: typeof entry.reason === "string" ? entry.reason : "rejected",
        }))
    : [];
  return {
    accepted: nonNegativeNumber(payload.accepted),
    duplicates: nonNegativeNumber(payload.duplicates),
    rejected,
  };
}
