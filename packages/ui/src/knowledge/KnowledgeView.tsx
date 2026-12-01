/**
 * 知识库主视图：承载 EvoFlow 的整页知识库界面（`knowledge-owned.jsx`）。
 *
 * ## 为什么复用 EvoFlow 页面而不是自绘
 *
 * 这套页面覆盖了库列表、文件夹树、导入/同步、检索、问答、Wiki、图谱、
 * 标签、手写笔记、阅读器与全部设置弹窗（约 460KB），交互细节（拖拽移动、
 * 分块面板、解析状态轮询）都是现成的。自绘版本只能覆盖其中一小部分，
 * 而且视觉与功能都会持续落后。
 *
 * 本文件只做三件宿主侧的事：
 * 1. 把本地网关的地址与 token 注入 `kb-api`（页面本身不知道桌面端凭据）；
 * 2. 把 provider 体系里的嵌入模型目录注入建库弹窗；
 * 3. 进入视图时把 hash 落到知识库路由（页面用 hash 区分列表/详情）。
 */
import React, { useEffect, useState } from "react";

import { useOptionalPlatform } from "../hooks/usePlatform.js";
import { useServices } from "../hooks/useServices.js";
import { logger } from "../logger.js";

import KnowledgeOwnedPage from "./knowledge-owned.jsx";
import {
  setKnowledgeGatewayAuthResolver,
  setKnowledgeHostBridge,
  setKnowledgeModelProvider,
  type KnowledgeModelOption,
} from "./kb-api.js";

/**
 * 判断一个模型是否可用于「向量嵌入」。
 *
 * 本仓的 provider 视图里没有 `capability` 字段，只能按名字猜。规则与
 * EvoFlow `model-classification.js` 的 `collectEmbeddingModelOptions` 一致：
 * 名字里带 embedding / embed / bge / m3 / text-embedding 的都算。
 * 放宽一点（宁可多列几个）比漏关键模型好；知识库侧还会再过滤一次。
 */
function looksLikeEmbeddingModel(name: string, modelId: string): boolean {
  const haystack = `${name} ${modelId}`.toLowerCase();
  return (
    haystack.includes("embedding") ||
    haystack.includes("embed") ||
    haystack.includes("bge") ||
    haystack.includes("m3") ||
    haystack.includes("nomic") ||
    haystack.includes("gte-")
  );
}

export function KnowledgeView(): React.JSX.Element {
  const { providerSettingsService } = useServices();
  const platform = useOptionalPlatform();
  /**
   * 等网关凭据 resolver 注册后再挂载页面。
   *
   * [踩过的坑] React 的 effect 自下而上执行：子页面（knowledge-owned）的取数
   * effect 会先于本组件的注入 effect 跑。若直接挂载，首次 `/bases` 请求既没有
   * base 也没有 token，退化成同源相对路径并失败，页面停在「还没有知识库」，
   * 之后也不会自动重试。
   */
  const [authReady, setAuthReady] = useState(false);

  // 本地网关凭据：桌面 main 每次启动随机生成，渲染进程只能通过平台桥接取。
  // 先取到凭据再挂载页面，避免首个 /bases 请求在“地址已注册、凭据未返回”
  // 的空档里退化成同源请求并失败（页面不会自动重试）。
  useEffect(() => {
    const getAuth = platform?.getLocalKnowledgeGatewayAuth;
    if (!getAuth) {
      setKnowledgeGatewayAuthResolver(null);
      setAuthReady(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const auth = await getAuth();
        if (cancelled) return;
        if (auth?.url && auth.token) {
          const resolved = { url: auth.url, token: auth.token };
          setKnowledgeGatewayAuthResolver(async () => resolved);
        } else {
          setKnowledgeGatewayAuthResolver(null);
        }
      } catch (error) {
        if (cancelled) return;
        logger.warn("[knowledge-view] 读取本地网关凭据失败", error);
        setKnowledgeGatewayAuthResolver(null);
      }
      setAuthReady(true);
    })();
    return () => {
      cancelled = true;
      setKnowledgeGatewayAuthResolver(null);
      setAuthReady(false);
    };
  }, [platform]);

  // EvoFlow 页面用 hash 路由；进入主视图时确保 hash 落在知识库域内，
  // 否则 parseOwnedRoute 会当成「不在知识库」而渲染空态。
  useEffect(() => {
    const hash = String(window.location.hash || "");
    if (!hash.startsWith("#/knowledge")) {
      window.location.hash = "/knowledge/owned";
    }
  }, []);

  // 原生目录选择 + 在文件管理器中打开：页面拿不到 React context，只能桥接。
  useEffect(() => {
    if (!platform) {
      setKnowledgeHostBridge(null);
      return;
    }
    setKnowledgeHostBridge({
      selectDirectory: () => platform.selectDirectory(),
      revealPath: (path) => platform.openInFileManager(path),
      ...(platform.saveFile
        ? { saveFile: (payload) => platform.saveFile!(payload) }
        : {}),
    });
    return () => setKnowledgeHostBridge(null);
  }, [platform]);

  // 注入模型目录。provider 视图是异步的，所以注入的是一个「取数函数」而不是
  // 一份快照 —— 知识库侧每次打开下拉时现调，永远拿到最新配置。
  useEffect(() => {
    setKnowledgeModelProvider(async (): Promise<KnowledgeModelOption[]> => {
      const view = await providerSettingsService.getView();
      const options: KnowledgeModelOption[] = [];
      const seen = new Set<string>();
      for (const provider of view.providers) {
        // 只有启用且可执行的 provider 才提供真正能跑的模型
        if (!provider.enabled || !provider.executable) continue;
        for (const model of provider.models) {
          if (!model.selectable) continue;
          const modelId = String(model.modelId ?? "").trim();
          if (!modelId || seen.has(modelId)) continue;
          // 本仓模型配置只有 modelId；展示名直接用 modelId（用户配的名字）。
          if (!looksLikeEmbeddingModel(modelId, modelId)) continue;
          seen.add(modelId);
          options.push({
            name: modelId,
            display_name: modelId,
            model: modelId,
            supportsChat: false,
          });
        }
      }
      return options;
    });

    return () => {
      // 离开知识库视图时撤掉注入，避免别的视图误用。
      setKnowledgeModelProvider(null);
    };
  }, [providerSettingsService]);

  return (
    <div className="knowledge-owned-outlet">
      {authReady ? (
        <KnowledgeOwnedPage />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <span className="text-ui-xs text-foreground-subtle">正在连接知识库…</span>
        </div>
      )}
    </div>
  );
}
