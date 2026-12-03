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
}

function readApiKey(access: unknown): string {
  if (!access || typeof access !== "object") return "";
  const raw = access as Record<string, unknown>;
  const type = typeof raw.type === "string" ? raw.type : "";
  if (type !== "api-key" && type !== "zhipu-coding-plan-api-key") return "";
  return typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
}

function readBaseUrl(api: unknown): string {
  if (!api || typeof api !== "object") return "";
  const raw = api as Record<string, unknown>;
  return typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
}

/**
 * 从 provider 视图里挑出可作为知识库聊天模型的条目。
 *
 * 判定条件：供应商已启用且可执行、模型已启用且可执行、有可用的 baseUrl 与密钥。
 * 不做名字猜测 —— provider 体系不区分「文本/向量」，猜测会把 embedding 混进来。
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
