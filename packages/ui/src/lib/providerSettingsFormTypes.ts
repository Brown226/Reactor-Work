import { isApiKeyAccess } from "@zcode/provider";
import type {
  ConfigValidationIssue,
  AccountProviderState,
  ModelConfigObject,
  ProviderConfigObject,
  ProviderSettingsProviderView,
} from "@zcode/provider";

/** 设置页面在一次编辑会话中使用的 Provider 状态。 */
export interface ProviderSettingsFormProvider extends Pick<
  ProviderSettingsProviderView,
  "providerName" | "templateId"
> {
  providerId: string;
  /** 仅本次显式改名的补丁；其他编辑不得把继承名称物化成个人配置。 */
  providerNameUpdate?: string | null;
  /** 仅本次显式开关的外层补丁；普通字段编辑不复制继承启停值。 */
  enabledUpdate?: boolean;
  enabled: boolean;
  /** Registry 根据当前 Official、Personal 与 Account Facts 得出的状态。 */
  executable: boolean;
  accountState?: AccountProviderState;
  issues?: readonly ConfigValidationIssue[];
  hasPersonalConfig: boolean;
  /** Renderer 只修改并提交这一份稀疏 Personal Overlay。 */
  personalConfig: ProviderConfigObject;
  /** 只读继承基线与即时表单展示值，不直接持久化。 */
  config: ProviderConfigObject;
  models: ProviderSettingsFormModel[];
}

/** 设置页面在一次编辑会话中使用的 Model 状态。 */
export interface ProviderSettingsFormModel {
  kind: "candidate";
  modelId: string;
  builtin: boolean;
  /** Personal Rule 叠加前的 Built-in Rule 解析结果，用于编辑器表达继承与稀疏覆盖。 */
  inheritedConfig?: ModelConfigObject;
  personalConfig: ModelConfigObject;
  /** 缺省或 true 表示跟随 Built-in 推荐配置；false 表示固定个人配置。 */
  useRecommendedConfig?: boolean;
  config: ModelConfigObject;
  hasPersonalConfig: boolean;
  executable: boolean;
  selectable: boolean;
  issues?: readonly ConfigValidationIssue[];
}

export function getProviderFormLabel(
  provider: Pick<ProviderSettingsFormProvider, "providerId" | "providerName">,
): string {
  return provider.providerName?.trim() || provider.providerId;
}

/**
 * 模型 ID 的展示名。
 *
 * 企业服务端为了区分同名模型，把下发标识拼成 `模型名@模型ID`（见 Server-V2
 * internal/model/service.go 的 AgentModel.Model）。这个标识必须原样用于请求与配置，
 * 但直接显示会让用户看到一长串 UUID 尾串。展示层只取 @ 之前的可读名，
 * 内部仍使用完整 modelId，不做任何截断存储。
 */
export function formatModelDisplayId(modelId: string): string {
  const at = modelId.lastIndexOf("@");
  if (at <= 0) return modelId;
  const readable = modelId.slice(0, at).trim();
  // 没有可读前缀时保留原值，避免把异常标识显示成空。
  return readable || modelId;
}

export function getProviderFormApiKey(
  provider: Pick<ProviderSettingsFormProvider, "config">,
): string {
  return isApiKeyAccess(provider.config.access) ? (provider.config.access.apiKey ?? "") : "";
}

export function getProviderFormApiKeyManagementUrl(
  provider: Pick<ProviderSettingsFormProvider, "config">,
): string | undefined {
  return isApiKeyAccess(provider.config.access)
    ? (provider.config.access.apiKeyManagementUrl ?? undefined)
    : undefined;
}
