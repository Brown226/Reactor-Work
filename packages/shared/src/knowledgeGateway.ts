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
 * 服务端下发的知识库模型目录条目。
 *
 * `embedding` 额外携带维度；`chat` 供知识库的问答与文档摘要使用
 * （库设置里的「解析摘要模型」）。
 */
export interface KnowledgeCatalogModel {
  readonly id: string;
  readonly model: string;
  readonly displayName: string;
  readonly kind: "embedding" | "rerank" | "chat";
  readonly dimension?: number;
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
