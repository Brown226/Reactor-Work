/**
 * 本地知识库网关的共享常量与类型。
 *
 * 网关只监听 127.0.0.1，但渲染进程与它不同源，必须开 CORS；开了 CORS 后
 * 任何网页都能向本机端口发请求，所以每个请求还要带一个每次启动随机生成的
 * token。常量放在 shared，保证服务端、桌面主进程与 Agent 工具用同一套
 * header 名，避免三处字面量漂移。
 */

/** 网关鉴权 header。 */
export const LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER = "x-zcode-knowledge-token";

/** Agent 进程读取的网关地址环境变量。 */
export const LOCAL_KNOWLEDGE_GATEWAY_URL_ENV = "ZCODE_KNOWLEDGE_GATEWAY_URL";

/** Agent 进程读取的网关 token 环境变量。 */
export const LOCAL_KNOWLEDGE_GATEWAY_TOKEN_ENV = "ZCODE_KNOWLEDGE_GATEWAY_TOKEN";

/** 渲染进程 / Agent 连接本地网关所需的地址与凭据。 */
export interface LocalKnowledgeGatewayAuth {
  /** 形如 `http://127.0.0.1:54321`。 */
  readonly url: string;
  /** 每次应用启动重新生成，不落盘。 */
  readonly token: string;
}

/**
 * 知识库模型目录条目（服务端下发或用户本地手工配置）。
 *
 * `embedding` 额外携带维度；`chat` 供知识库的问答与文档摘要使用
 * （库设置里的「解析摘要模型」）。
 *
 * `baseUrl` / `apiKey` 只有本地条目才有：本地模型可能和服务端网关不是同一个
 * 端点、也不是同一把密钥，因此不能沿用整份配置里的全局 baseUrl/apiKey。
 */
export interface KnowledgeCatalogModel {
  readonly id: string;
  readonly model: string;
  readonly displayName: string;
  readonly kind: "embedding" | "rerank" | "chat";
  readonly dimension?: number;
  /** 条目自带端点（本地模型）；缺省表示用运行时配置里的全局 baseUrl。 */
  readonly baseUrl?: string;
  /** 条目自带密钥（本地模型）；缺省表示用运行时配置里的全局 apiKey。 */
  readonly apiKey?: string;
  /** 来源：服务端下发 or 用户本地配置。缺省按 server 处理。 */
  readonly source?: "server" | "local";
  /**
   * 是否支持图片输入（视觉能力）。
   *
   * OCR 那条链路必须靠它筛：扫描件识别要模型真能读图，把纯文本模型列进去
   * 用户选了也只会得到「模型不支持图片」的运行时错误，而且错在下一次上传时
   * 才暴露。缺省视为 false —— 宁可让下拉少一项，也不能让用户选到一个必然失败的。
   */
  readonly supportsImage?: boolean;
}

/** Host 凭据库中的非秘密知识库模型投影。 */
export interface KnowledgeModelCatalog {
  readonly version: 1;
  readonly gatewayBaseUrl: string;
  readonly models: readonly KnowledgeCatalogModel[];
}

/** 通过本地 stdio 注入 sidecar 的运行时模型配置；apiKey 只存在内存中。 */
export interface KnowledgeRuntimeModelConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly embeddingModels: readonly KnowledgeCatalogModel[];
  readonly rerankModels: readonly KnowledgeCatalogModel[];
  readonly chatModels: readonly KnowledgeCatalogModel[];
}

/**
 * 凭据库中「本地知识库模型」的键。
 *
 * 存凭据库而不是 sidecar 的 settings.json：条目里含 API Key，凭据库是加密的，
 * 而 sidecar 的 SecretStore 是纯内存实现（重启即失效，也不该落明文）。
 *
 * 放在 shared：渲染层保存表单要写它，主进程投影模型要读它，两侧必须同一份常量。
 */
export const LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY = "knowledge:localModels";

/** 用户在本机设置里手工配置的一条知识库模型。 */
export interface LocalKnowledgeModelEntry {
  readonly kind: "embedding" | "rerank";
  readonly name: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly dimension?: number;
}

/**
 * 解析凭据库里的本地模型配置。
 *
 * 容忍缺字段与坏 JSON：这是用户手填的配置，不能因为一行写坏就让整份模型
 * 投影返回 null（那会让服务端下发的模型也一起消失）。
 */
export function parseLocalKnowledgeModels(raw: string | null): LocalKnowledgeModelEntry[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const models = (value as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  const out: LocalKnowledgeModelEntry[] = [];
  for (const item of models) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const kind = row.kind === "rerank" ? "rerank" : row.kind === "embedding" ? "embedding" : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const model = typeof row.model === "string" ? row.model.trim() : "";
    const baseUrl = typeof row.baseUrl === "string" ? row.baseUrl.trim() : "";
    const apiKey = typeof row.apiKey === "string" ? row.apiKey.trim() : "";
    // API Key 可以为空：本地端点常不需要密钥，sidecar 会在条目缺省时回落到全局密钥。
    // 早先这里把 apiKey 当必填，导致设置页保存成功、重进页面却被解析器整条丢弃。
    if (!kind || !name || !model || !baseUrl) continue;
    const dimension = Number(row.dimension);
    out.push({
      kind,
      name,
      model,
      baseUrl,
      apiKey,
      ...(kind === "embedding" && Number.isFinite(dimension) && dimension > 0 ? { dimension } : {}),
    });
  }
  return out;
}
