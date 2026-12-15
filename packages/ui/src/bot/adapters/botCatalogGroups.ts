/**
 * 侧栏分组与模型目录端点。
 *
 * 从 botStore 拆出，只为守住单文件行数上限：这两组逻辑都不碰会话运行时，
 * 只读写 localStorage 组织字段与模型 Registry 视图。
 */
import {
  readFlags,
  readSections,
  writeFlags,
  writeSections,
} from "./rosterSource.js";

export interface CatalogModelReasoning {
  efforts: Array<{ id: string; name: string }>;
  defaultEffort?: string;
}

export interface CatalogDeps {
  workspacePath: string;
  listProviders(): Promise<
    Array<{
      providerId: string;
      providerName?: string;
      needsKey?: boolean;
      models: Array<{
        modelId: string;
        label?: string;
        kind?: string;
        reasoning?: CatalogModelReasoning;
      }>;
    }>
  >;
  defaultModel(): string | null;
}

export function createCatalogGroups(deps: CatalogDeps, invalidate: () => void) {
  return {
    /**
     * 侧栏分组。睿核智伴没有「分组」这个持久化实体，但它是纯展示组织，
     * 与 persona 一样放 localStorage（键 `reactor-bot-sections-v1`）。
     *
     * 为什么必须真做而不是抛错：顶部工具条的「新建分组」按钮是独立渲染的
     * （sidebar.js:792），sections 为空也不会让它消失，抛错就是「每次点都弹红字」。
     */
    async saveSection(payload: { id?: string; name?: string } | null) {
      const sections = readSections();
      const name = payload?.name?.trim() ?? "";
      const id = payload?.id;
      if (!id) {
        // 未命名分组给一个可读的默认名，用户随后可改。
        const created = { id: `section-${Date.now()}`, name: name || "新分组" };
        writeSections([...sections, created]);
        invalidate();
        return created;
      }
      const next = sections.map((row) =>
        row.id === id ? { ...row, name: name || row.name } : row,
      );
      writeSections(next);
      invalidate();
      return next.find((row) => row.id === id) ?? null;
    },

    async orderSections(payload: { ids?: string[] } | null) {
      const ids = payload?.ids ?? [];
      if (ids.length === 0) return { ok: true };
      const sections = readSections();
      const byId = new Map(sections.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter(
          (row): row is { id: string; name: string } => row !== undefined,
        );
      // 未出现在 ids 里的分组追加在后面，避免丢数据。
      const rest = sections.filter((row) => !ids.includes(row.id));
      writeSections([...ordered, ...rest]);
      invalidate();
      return { ok: true };
    },

    async deleteSection(payload: { id?: string } | null) {
      const id = payload?.id;
      if (!id) return { ok: false };
      writeSections(readSections().filter((row) => row.id !== id));
      // 该分组下的 Agent 解除归属，否则它们会挂在已不存在的分组上（侧栏不显示）。
      const flags = readFlags();
      let touched = false;
      for (const [projectId, value] of Object.entries(flags)) {
        if (value.sectionId === id) {
          flags[projectId] = { ...value, sectionId: null };
          touched = true;
        }
      }
      if (touched) writeFlags(flags);
      invalidate();
      return { ok: true };
    },

    async models() {
      // DS-Bot 的 Models 页读的是 { models, defaultModel }，models 每项含
      // ref / label / needsKey / reasoning。睿核智伴的 ModelSelectionView 提供
      // providerId + modelId，这里拼成 DS-Bot 的 ref 形态（`provider/model`）。
      const providers = await deps.listProviders();
      const models = providers.flatMap((provider) =>
        provider.models.map((model) => ({
          ref: `${provider.providerId}/${model.modelId}`,
          // DS-Bot 的模型项同时读 name（气泡/按钮文案）和 label（设置页）。
          // 只给 label 会让模型选择器渲染成一排没有文字的按钮。
          name: model.label ?? model.modelId,
          label: model.label ?? model.modelId,
          provider: provider.providerId,
          providerName: provider.providerName ?? provider.providerId,
          needsKey: provider.needsKey === true,
          ...(model.kind ? { kind: model.kind } : {}),
          // 模型菜单的 Thinking 区读 reasoning；缺它时用户无法选思考档位。
          ...(model.reasoning ? { reasoning: model.reasoning } : {}),
        })),
      );
      return { models, defaultModel: deps.defaultModel() };
    },

    async providers() {
      // [本地定制] 必须带 `available` / `addable`，否则 models 页是空的。
      //
      // providers-page.js 第 26 行是 `if (!view.available) return 拒绝文案`。
      // 早前这里只返回 `{ providers }`，`view.available` 是 undefined → 页面直接
      // 渲染「这个睿核智伴不能设置模型服务商」，用户看到的就是一片空白。
      // 上游形状是 `{ available, providers, addable }`；`addable` 为空也必须给，
      // 否则 `view.addable.length` 抛错。
      //
      // 每项还要带 `key`（{configured, writable}）与 `removable`，否则 ProviderRow
      // 的 `keyState(provider.key)` 取不到状态、删除按钮也不出现。
      const providers = await deps.listProviders();
      return {
        available: true,
        addable: [],
        providers: providers.map((provider) => ({
          id: provider.providerId,
          name: provider.providerName ?? provider.providerId,
          needsKey: provider.needsKey === true,
          // 睿核智伴的 API key 由应用级「模型和 API Key」设置页统一管理，不在这里读写。
          key: { configured: provider.needsKey !== true, writable: false },
          removable: false,
          models: provider.models.map((model) => ({
            id: model.modelId,
            ref: `${provider.providerId}/${model.modelId}`,
            name: model.label ?? model.modelId,
          })),
        })),
      };
    },

    async efforts(payload: { ref?: string } | null) {
      // DS-Bot 的模型菜单在 roster.models 缺 reasoning 时才回落到这个端点。
      // 正常情况下 listModels 已带 reasoning；这里按 ref 再查一次，保证上游
      // 升级后即便模型项没带 reasoning 也能选档位。
      const ref = payload?.ref;
      if (!ref) return { efforts: [] };
      const providers = await deps.listProviders();
      for (const provider of providers) {
        for (const model of provider.models) {
          if (
            `${provider.providerId}/${model.modelId}` === ref &&
            model.reasoning
          )
            return model.reasoning;
        }
      }
      return { efforts: [] };
    },

    /**
     * 工作区与文件夹。
     * DS-Bot 的 General 页用它显示「团队工作区」；睿核智伴的对应物就是当前工作区，
     * 所以原样返回当前路径，不伪造多选。
     */
    async folders() {
      return { team: deps.workspacePath };
    },
    async folderList() {
      return { folders: [] };
    },
    async folderPick() {
      throw Object.assign(new Error("睿核智伴请用侧栏的项目入口选择文件夹"), {
        code: "bot/unsupported",
      });
    },
  };
}
