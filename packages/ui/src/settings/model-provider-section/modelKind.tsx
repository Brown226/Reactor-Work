/**
 * 模型设置的「模型类型」分段。
 *
 * ## 类型清单以服务端为准
 *
 * `models` 表的约束是 `kind IN ('text','image','video','embedding','rerank')`，
 * 这里一一对应，不再自造分类。模型自己带的 `config.kind` 优先，缺省才按名字猜。
 *
 * ## 为什么用 context 而不是一层层传 props
 *
 * 分段在页面顶部（`SectionLayout`），真正要读它的是最深处的
 * `ProviderModelsSection`：中间隔着 Layout → Detail → InlineEditableProviderCard。
 * 为此改四层 props 只是搬运，context 更贴近「页面级视图状态」的语义。
 */
import { createContext, useContext, type ReactNode } from "react";

import { SegmentedTabs } from "@/components/ui/segmented-tabs.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export type ProviderModelKindTab = "text" | "image" | "video" | "embedding" | "rerank";

/**
 * 分段顺序按「实际可用性」排，不按服务端枚举顺序。
 *
 * 对话 → 向量 → 重排序 → 图像 → 视频：
 * 前三个是**当下真在用**的（对话跑会话、向量/重排序跑知识库检索），
 * 图像和视频暂时没有服务端实例、也没有自己的配置入口，放最后不占视线。
 */
export const PROVIDER_MODEL_KIND_TABS: Array<{ kind: ProviderModelKindTab; labelId: string }> = [
  { kind: "text", labelId: "settings.modelProvider.tabText" },
  { kind: "embedding", labelId: "settings.modelProvider.tabEmbedding" },
  { kind: "rerank", labelId: "settings.modelProvider.tabRerank" },
  { kind: "image", labelId: "settings.modelProvider.tabImage" },
  { kind: "video", labelId: "settings.modelProvider.tabVideo" },
];

const ModelKindContext = createContext<ProviderModelKindTab>("text");

export function ProviderModelKindProvider({
  value,
  children,
}: {
  value: ProviderModelKindTab;
  children: ReactNode;
}): React.JSX.Element {
  return <ModelKindContext.Provider value={value}>{children}</ModelKindContext.Provider>;
}

export function useProviderModelKind(): ProviderModelKindTab {
  return useContext(ModelKindContext);
}

/** 按模型名推断类型；只有配置里没写 kind 时才用得上。 */
export function classifyProviderModelKind(modelId: string): ProviderModelKindTab {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("rerank")) return "rerank";
  if (/(embed|bge|gte-|nomic|text-embedding)/.test(id)) return "embedding";
  if (/(sora|kling|runway|veo|video)/.test(id)) return "video";
  if (/(dall-e|dalle|flux|sdxl|stable-diffusion|image|midjourney)/.test(id)) return "image";
  return "text";
}

/** 供应商服务的模型类型；缺省 `text`，兼容所有既有配置。 */
export function providerKind(provider: {
  config?: { kind?: string } | null;
}): ProviderModelKindTab {
  const declared = String(provider.config?.kind || "").toLowerCase();
  const known: string[] = ["text", "image", "video", "embedding", "rerank"];
  return (known.includes(declared) ? declared : "text") as ProviderModelKindTab;
}

/** 一个模型条目的实际类型：配置里的 kind 优先，否则按模型名推断。 */
export function resolveProviderModelKind(model: {
  modelId: string;
  config?: { kind?: string } | null;
}): ProviderModelKindTab {
  const declared = String(model.config?.kind || "").toLowerCase();
  const known: string[] = ["text", "image", "video", "embedding", "rerank"];
  if (known.includes(declared)) return declared as ProviderModelKindTab;
  return classifyProviderModelKind(model.modelId);
}

/**
 * 顶部类型切换。
 *
 * 用全应用统一的胶囊分段（`SegmentedTabs`），不另造一套 Tab 外观：
 * 同层级只允许一种选中语言，否则设置页里会出现两套「选中」样式。
 */
export function ProviderModelKindTabs({
  value,
  counts,
  onChange,
}: {
  value: ProviderModelKindTab;
  counts: Record<ProviderModelKindTab, number>;
  onChange: (next: ProviderModelKindTab) => void;
}): React.JSX.Element {
  const { intl } = useZCodeIntl();
  const items = PROVIDER_MODEL_KIND_TABS.map((tab) => ({
    value: tab.kind,
    label: `${intl.formatMessage({ id: tab.labelId })} ${counts[tab.kind]}`,
  }));
  return (
    <SegmentedTabs
      ariaLabel={intl.formatMessage({ id: "settings.modelProvider.modelKindAria" })}
      items={items}
      onValueChange={onChange}
      size="lg"
      value={value}
    />
  );
}
