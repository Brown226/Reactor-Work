import { describe, expect, it } from "vitest";

import {
  LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
  parseLocalKnowledgeModels,
} from "@zcode/shared";

import type { ICredentialService } from "../src/credential/credential.js";
import {
  SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
  loadServerV2KnowledgeModelConfig,
} from "../src/reactor-server/serverV2Mapping.js";

/** 只实现 load 的最小凭据服务：这些用例只关心读投影。 */
function credentialsWith(values: Record<string, string>): ICredentialService {
  return {
    load: async (key: string) => values[key] ?? null,
    save: async () => undefined,
    delete: async () => undefined,
    inspectStore: async () => ({ status: "healthy" }),
    recoverStore: async () => ({ status: "changed" }),
  } as unknown as ICredentialService;
}

function localModelsRaw(models: unknown[]): string {
  return JSON.stringify({ models });
}

const LOCAL_EMBEDDING = {
  kind: "embedding",
  name: "bge-m3",
  model: "BAAI/bge-m3",
  baseUrl: "https://local.example/v1",
  apiKey: "local-key",
  dimension: 1024,
};

const LOCAL_RERANK = {
  kind: "rerank",
  name: "bge-reranker-v2-m3",
  model: "BAAI/bge-reranker-v2-m3",
  baseUrl: "https://rerank.example/v1",
  apiKey: "rerank-key",
};

const SERVER_CATALOG = JSON.stringify({
  version: 1,
  gatewayBaseUrl: "https://gateway.example/v1",
  models: [
    {
      id: "server-embedding",
      model: "server-embedding",
      displayName: "Server Embedding",
      kind: "embedding",
      dimension: 1536,
    },
    { id: "server-chat", model: "server-chat", displayName: "Server Chat", kind: "chat" },
  ],
});

const SERVER_KEY = JSON.stringify({
  id: "key-1",
  apiKey: "gateway-key",
  name: "k",
  expiresAt: "2099-01-01T00:00:00Z",
});

describe("知识库本地模型投影", () => {
  it("未登录时也能下发（服务端目录与密钥都不存在）", async () => {
    const config = await loadServerV2KnowledgeModelConfig(
      credentialsWith({
        [LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: localModelsRaw([LOCAL_EMBEDDING, LOCAL_RERANK]),
      }),
    );

    expect(config).not.toBeNull();
    expect(config?.embeddingModels).toHaveLength(1);
    expect(config?.embeddingModels[0]?.model).toBe("BAAI/bge-m3");
    expect(config?.embeddingModels[0]?.source).toBe("local");
    // 本地条目自带端点与密钥，不能沿用服务端的网关地址。
    expect(config?.embeddingModels[0]?.baseUrl).toBe("https://local.example/v1");
    expect(config?.embeddingModels[0]?.apiKey).toBe("local-key");
    expect(config?.rerankModels[0]?.baseUrl).toBe("https://rerank.example/v1");
  });

  it("登录后排在服务端目录之前，服务端模型仍保留", async () => {
    const config = await loadServerV2KnowledgeModelConfig(
      credentialsWith({
        "reactor:v2:gatewayBaseUrl": "https://gateway.example/v1",
        "reactor:v2:modelApiKey": SERVER_KEY,
        [SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: SERVER_CATALOG,
        [LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: localModelsRaw([LOCAL_EMBEDDING]),
      }),
    );

    expect(config?.embeddingModels[0]?.model).toBe("BAAI/bge-m3");
    expect(config?.embeddingModels[1]?.model).toBe("server-embedding");
    expect(config?.chatModels[0]?.model).toBe("server-chat");
  });

  it("同名条目以本地为准，不重复下发", async () => {
    const config = await loadServerV2KnowledgeModelConfig(
      credentialsWith({
        [SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: SERVER_CATALOG,
        "reactor:v2:modelApiKey": SERVER_KEY,
        [LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: localModelsRaw([
          { ...LOCAL_EMBEDDING, model: "server-embedding" },
        ]),
      }),
    );

    const same = config?.embeddingModels.filter((model) => model.model === "server-embedding");
    expect(same).toHaveLength(1);
    expect(same?.[0]?.source).toBe("local");
  });

  it("坏 JSON 不会拖垮整份投影", async () => {
    expect(parseLocalKnowledgeModels("{not json")).toEqual([]);

    const config = await loadServerV2KnowledgeModelConfig(
      credentialsWith({
        "reactor:v2:modelApiKey": SERVER_KEY,
        [SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: SERVER_CATALOG,
        [LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY]: "{not json",
      }),
    );
    // 本地配置写坏时服务端目录必须照常可用。
    expect(config?.embeddingModels[0]?.model).toBe("server-embedding");
  });

  it("什么都没配时返回 null，保持原有降级行为", async () => {
    expect(await loadServerV2KnowledgeModelConfig(credentialsWith({}))).toBeNull();
  });
});
