/**
 * 把本地供应商的聊天模型注入知识库 sidecar。
 *
 * ## 为什么需要这一步
 *
 * 知识库的模型来源原先只有企业服务端下发的目录（`/api/v1/models`），
 * 用户在「设置 → 模型设置」里额外添加的本地供应商（如阶跃星辰）完全不在其中，
 * 于是库设置的「解析摘要模型」只能选到服务端那几个。
 *
 * 这里从 provider 体系读出本地供应商的可用聊天模型，连端点与密钥一起送给
 * sidecar（`PUT /api/knowledge/owned/chat-models`）。sidecar 单独存一份，
 * 与 Host 下发的目录合并展示，互不覆盖。
 *
 * ## 只注入聊天模型
 *
 * embedding / rerank 不在此列：向量维度与向量空间必须由服务端目录统一，
 * 混入本地供应商会让同一个库的索引维度不一致，检索直接失效。
 */
import type { ProviderSettingsView } from "@zcode/provider";

import { api } from "./kb-api.js";
import { logger } from "../logger.js";

/** 单个本地聊天模型条目，字段与 sidecar 的 `kb.chatModels.set` 对齐。 */
interface LocalChatModelEntry {
  name: string;
  model: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  providerId: string;
  /** 视觉能力：OCR 下拉只列支持图片输入的模型，这里必须如实带上。 */
  supportsImage: boolean;
}

/** 模型级 kind：provider 侧对话模型标 `text`，缺省也按 text 处理。 */
function readModelKind(model: { effectiveConfig?: unknown }): string {
  const config = model.effectiveConfig as Record<string, unknown> | undefined;
  const raw = typeof config?.kind === "string" ? config.kind.trim().toLowerCase() : "";
  return raw || "text";
}

/** 从模型的 `properties.inputFormat.supportsImage` 读视觉能力，缺省 false。 */
/**
 * 从模型自己的**显式**配置里读视觉能力。
 *
 * 只认 `personalExactConfig.properties.inputFormat.supportsImage === true`：
 * 这个字段代表用户（或服务端目录）为「这一个模型」单独声明过它能读图。
 *
 * 早先读 `effectiveConfig`，那是**继承后**的结果 —— provider 模板的默认值会
 * 把 `supportsImage` 填成 true，于是几十个纯文本模型全被当成视觉模型，
 * OCR 下拉里能选到 `deepseek-v4.1-flash` 这类读不了图的条目，筛选形同虚设。
 *
 * 代价是没有显式声明过的模型一律不算视觉模型（宁可少列，也不让用户选到必然失败的）。
 */
function readSupportsImage(model: { personalExactConfig?: unknown }): boolean {
  const exact = model.personalExactConfig as Record<string, unknown> | undefined;
  const properties = exact?.properties as Record<string, unknown> | undefined;
  const inputFormat = properties?.inputFormat as Record<string, unknown> | undefined;
  return inputFormat?.supportsImage === true;
}

/**
 * 从 provider 的 access 配置里取出可用的密钥。
 *
 * 早先这里按 `type` 白名单过滤，只认 `api-key` 与 `zhipu-coding-plan-api-key`，
 * 结果是 oauth / 浏览器登录 之类认证方式的供应商整批进不了知识库 —— 它们在
 * 请求时最终都会落成同一个 `Authorization: Bearer <token>`，密钥字段名不同而已。
 *
 * 现在不看 type：按已知字段名依次挑第一个非空字符串。字段名兜底的顺序是
 * `apiKey` → `api_key` → `token` → `accessToken` → `key`，覆盖现有几种认证形态。
 * 全都为空才判定为不可用——空密钥发出去只会得到 401，比不显示更糟。
 */
function readApiKey(access: unknown): string {
  if (!access || typeof access !== "object") return "";
  const raw = access as Record<string, unknown>;
  for (const field of ["apiKey", "api_key", "token", "accessToken", "key"] as const) {
    const value = raw[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function readBaseUrl(api: unknown): string {
  if (!api || typeof api !== "object") return "";
  const raw = api as Record<string, unknown>;
  return typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
}

/**
 * 从 provider 视图里挑出可作为知识库聊天模型的条目。
 *
 * 判定条件：供应商已启用且可执行、模型已启用且可执行、模型类型为对话（text）、
 * 有可用的 baseUrl 与密钥。按模型上的 `kind` 判定而不是猜名字 —— 猜名字会把
 * embedding 混进来，用户在「解析摘要模型」里选到它之后每次调用都会失败。
 */
export function collectLocalChatModels(view: ProviderSettingsView | null): LocalChatModelEntry[] {
  if (!view) return [];
  const out: LocalChatModelEntry[] = [];
  const seen = new Set<string>();
  for (const provider of view.providers) {
    if (!provider.enabled || !provider.executable) continue;
    const baseUrl = readBaseUrl(provider.effectiveConfig.api);
    const apiKey = readApiKey(provider.effectiveConfig.access);
    if (!baseUrl || !apiKey) continue;
    for (const model of provider.models) {
      if (!model.enabled || !model.executable) continue;
      // 注释一直说「只注入聊天模型」，但早先这里没有真正判 kind，
      // 结果向量 / 重排序模型也混进了对话框的下拉里。补上这道闸。
      if (readModelKind(model) !== "text") continue;
      const name = String(model.modelId || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({
        name,
        model: name,
        displayName: name,
        baseUrl,
        apiKey,
        providerId: provider.providerId,
        supportsImage: readSupportsImage(model),
      });
    }
  }
  return out;
}

/**
 * 读取本地供应商的聊天模型并推给 sidecar。
 *
 * 幂等：每次都整体覆盖，sidecar 侧以最后一次为准。
 * 失败只记日志，不影响知识库其它功能（本地模型是增强项，不是必需项）。
 */
export async function syncLocalChatModels(
  providerSettingsService: { getView(input?: { includeHidden?: boolean }): Promise<ProviderSettingsView> },
): Promise<number> {
  try {
    const view = await providerSettingsService.getView();
    const models = collectLocalChatModels(view);
    await api.setLocalChatModels(models);
    logger.info("[knowledge] 本地聊天模型已同步", { count: models.length });
    return models.length;
  } catch (error) {
    logger.warn("[knowledge] 同步本地聊天模型失败，知识库仍可用服务端模型", error);
    return 0;
  }
}
