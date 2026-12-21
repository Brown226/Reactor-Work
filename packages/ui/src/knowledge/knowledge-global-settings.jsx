import React, { useCallback, useEffect, useState } from "react";
import { stageAtLeast } from "@zcode/shared";

import { api } from "./kb-api.js";

/**
 * 知识库全局设置（2026-12-13）。
 *
 * 定位：这里管「怎么索引、怎么检索、新库默认开什么能力」；每个库自己的
 * 名称/介绍、当前索引事实和重建操作留在库设置里。
 *
 * 保存语义：
 * - 默认向量/重排/对话模型 → 只作为后续新建库的默认值（已有库换模型必须重建，
 *   不能静默改，否则那个库直接搜不到）。
 * - 检索片段数 / 上下文预算 → 保存时由 sidecar 写到所有现存库（只影响提问）。
 * - 四个能力开关 → 只作为新建库的默认开/关，不动已有库。
 */
export default function KnowledgeGlobalSettings({ open, onClose, onSaved, notify }) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [tab, setTab] = useState("models");
  const [models, setModels] = useState([]);
  const [chatModels, setChatModels] = useState([]);
  const [rerankModels, setRerankModels] = useState([]);
  /*
   * OCR 下拉的候选：只保留明确支持图片输入的对话模型。
   *
   * 之前这里直接复用 chatModels，等于把纯文本模型也列进去 —— 用户选中之后
   * 只有在下次上传扫描件时才会撞上「模型不支持图片」。`supportsImage` 由 Host
   * 从模型设置里的「输入类型」投影下来，缺省按 false 处理：宁可少列一项，
   * 也不让下拉里出现一个必然失败的选项。
   */
  const visionModels = chatModels.filter((m) => m && m.supportsImage === true);
  const [form, setForm] = useState({
    defaultEmbeddingModel: "",
    defaultRerankModel: "",
    chatModel: "",
    ocrModel: "",
    defaultRetrievalK: 6,
    defaultContextCharBudget: 12000,
    defaultChunkSize: "",
    defaultChunkOverlap: "",
    defaultVectorEnabled: true,
    defaultSummaryEnabled: false,
    defaultGraphEnabled: false,
    defaultWikiEnabled: false,
    ocrEnabled: false,
  });
  const [initial, setInitial] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settings, catalog] = await Promise.all([
        api.getOwnedKnowledgeSettings(),
        api.listModels(),
      ]);
      setModels(catalog.models || []);
      setChatModels(catalog.chatModels || []);
      setRerankModels(catalog.rerankModels || []);
      const next = {
        defaultEmbeddingModel: String(
          settings.defaultEmbeddingModel || settings.effectiveEmbeddingModel || "",
        ),
        defaultRerankModel: String(settings.defaultRerankModel || ""),
        chatModel: String(settings.chatModel || ""),
        ocrModel: String(settings.ocrModel || ""),
        defaultRetrievalK: Number(settings.defaultRetrievalK ?? 6),
        defaultContextCharBudget: Number(settings.defaultContextCharBudget ?? 12000),
        defaultChunkSize: settings.defaultChunkSize
          ? String(settings.defaultChunkSize)
          : "",
        defaultChunkOverlap: settings.defaultChunkOverlap
          ? String(settings.defaultChunkOverlap)
          : "",
        defaultVectorEnabled: settings.defaultVectorEnabled !== false,
        defaultSummaryEnabled: Boolean(settings.summaryDefaultEnabled),
        defaultGraphEnabled: Boolean(settings.defaultGraphEnabled),
        defaultWikiEnabled: Boolean(settings.defaultWikiEnabled),
        ocrEnabled: Boolean(settings.ocrEnabled),
      };
      setForm(next);
      setInitial(next);
    } catch (e) {
      notify?.(e?.message || "读取全局设置失败");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const patch = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    const k = Number(form.defaultRetrievalK);
    const budget = Number(form.defaultContextCharBudget);
    if (!Number.isInteger(k) || k < 1 || k > 20) {
      notify?.("检索片段数需在 1–20 之间");
      return;
    }
    if (!Number.isFinite(budget) || budget < 500 || budget > 50000) {
      notify?.("上下文预算需在 500–50000 字符之间");
      return;
    }
    const chunkSizeText = String(form.defaultChunkSize ?? "").trim();
    const chunkOverlapText = String(form.defaultChunkOverlap ?? "").trim();
    const chunkSize = chunkSizeText ? Number(chunkSizeText) : null;
    const chunkOverlap = chunkOverlapText ? Number(chunkOverlapText) : null;
    if (
      chunkSize !== null &&
      (!Number.isFinite(chunkSize) || chunkSize < 64 || chunkSize > 8192)
    ) {
      notify?.("分块大小需在 64–8192 字符之间");
      return;
    }
    if (
      chunkOverlap !== null &&
      (!Number.isFinite(chunkOverlap) || chunkOverlap < 0)
    ) {
      notify?.("分块重叠不能为负数");
      return;
    }
    if (chunkSize !== null && chunkOverlap !== null && chunkOverlap >= chunkSize) {
      notify?.("分块重叠必须小于分块大小");
      return;
    }
    setSaving(true);
    try {
      const retrievalChanged =
        !initial ||
        k !== Number(initial.defaultRetrievalK) ||
        budget !== Number(initial.defaultContextCharBudget);
      // 清空也是有效操作（= 复位成「跟随模型推荐」），所以不能只在有值时才算变化。
      const chunkChanged =
        !initial ||
        String(initial.defaultChunkSize ?? "") !== chunkSizeText ||
        String(initial.defaultChunkOverlap ?? "") !== chunkOverlapText;
      const payload = {
        defaultEmbeddingModel: form.defaultEmbeddingModel || null,
        defaultRerankModel: form.defaultRerankModel || null,
        chatModel: form.chatModel || null,
        ocrModel: form.ocrModel || "",
        defaultVectorEnabled: form.defaultVectorEnabled,
        summaryDefaultEnabled: form.defaultSummaryEnabled,
        defaultGraphEnabled: form.defaultGraphEnabled,
        defaultWikiEnabled: form.defaultWikiEnabled,
        ocrEnabled: form.ocrEnabled,
      };
      // 只有真的改了检索参数才带上，避免「只换模型」把各库自定义的 k/预算覆盖掉。
      if (retrievalChanged) {
        payload.defaultRetrievalK = k;
        payload.defaultContextCharBudget = budget;
      }
      if (chunkChanged) {
        // null 明确表示「不覆盖」：后端会存 0，且不会改动现有库的分块值。
        payload.defaultChunkSize = chunkSize;
        payload.defaultChunkOverlap = chunkOverlap;
      }
      await api.setOwnedKnowledgeSettings(payload);
      notify?.(
        retrievalChanged || chunkChanged
          ? "全局设置已保存；分块/检索参数已同步（分块需重建索引才生效）"
          : "全局设置已保存",
      );
      onSaved?.();
      onClose?.();
    } catch (e) {
      notify?.(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="ko-sheet-backdrop"
      data-testid="ko-global-settings"
      onClick={() => {
        if (!saving) onClose?.();
      }}
      role="presentation"
    >
      <div
        aria-labelledby="ko-global-settings-title"
        aria-modal="true"
        className="ko-sheet"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
      >
        <header className="ko-sheet__hero">
          <span className="ko-sheet__eyebrow">KNOWLEDGE SETTINGS</span>
          <h2 id="ko-global-settings-title">知识库设置</h2>
          <p className="ko-sheet__lead">全局策略：模型默认值、检索参数、新库默认能力</p>
          <button
            aria-label="关闭"
            className="ko-sheet__close"
            disabled={saving}
            onClick={() => onClose?.()}
            type="button"
          >
            ×
          </button>
        </header>

        <div className="ko-sheet__body">
          <div className="ko-sheet__tabs" role="tablist">
            {[
              ["models", "模型"],
              ["retrieval", "分块与检索"],
              ["capabilities", "能力"],
            ].map(([key, label]) => (
              <button
                aria-selected={tab === key}
                className={`ko-sheet__tab${tab === key ? " is-active" : ""}`}
                key={key}
                onClick={() => setTab(key)}
                role="tab"
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "models" ? (
            <section className="ko-sheet__block">
              <div className="ko-sheet__block-head">
                <h3>默认模型</h3>
              </div>
              <p className="ko-sheet__hint">
                这里只决定「新建库默认用什么」。已有库换向量模型必须重建索引，
                所以不会在这里静默修改。
              </p>
              <label className="ko-sheet__field">
                <span>默认向量模型</span>
                <select
                  disabled={loading || saving || !models.length}
                  onChange={(e) => patch("defaultEmbeddingModel", e.target.value)}
                  value={form.defaultEmbeddingModel}
                >
                  <option value="">
                    {models.length ? "跟随可用模型（第一个）" : "暂无可用向量模型"}
                  </option>
                  {models.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.display_name || m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ko-sheet__field">
                <span>默认重排序模型</span>
                <select
                  disabled={loading || saving || !rerankModels.length}
                  onChange={(e) => patch("defaultRerankModel", e.target.value)}
                  value={form.defaultRerankModel}
                >
                  <option value="">
                    {rerankModels.length ? "自动（有则用）" : "暂无重排序模型"}
                  </option>
                  {rerankModels.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.display_name || m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ko-sheet__field">
                <span>对话模型（解析摘要 / 图谱抽取）</span>
                <select
                  disabled={loading || saving || !chatModels.length}
                  onChange={(e) => patch("chatModel", e.target.value)}
                  value={form.chatModel}
                >
                  <option value="">
                    {chatModels.length ? "跟随当前会话模型" : "暂无可用对话模型"}
                  </option>
                  {chatModels.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.display_name || m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ko-sheet__field">
                <span>OCR 视觉模型（图片 / 扫描件）</span>
                <select
                  disabled={loading || saving || !visionModels.length}
                  onChange={(e) => patch("ocrModel", e.target.value)}
                  value={form.ocrModel}
                >
                  <option value="">
                    {visionModels.length ? "跟随对话模型（需支持图片输入）" : "暂无支持图片输入的模型"}
                  </option>
                  {visionModels.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.display_name || m.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="ko-sheet__hint">
                OCR 模型只在「能力 → 图片与扫描件 OCR」开启后才会被调用；
                下拉里只列出输入类型含图片的模型，不选就复用上面的对话模型。
              </p>
              {!visionModels.length ? (
                <p className="ko-sheet__hint">
                  当前没有支持图片输入的模型。请先到「设置 → 模型设置」给某个对话模型
                  勾上「输入类型 → 图片」，它才会出现在这里，否则 OCR 无法工作。
                </p>
              ) : null}
            </section>
          ) : null}

          {tab === "retrieval" ? (
            <section className="ko-sheet__block">
              <div className="ko-sheet__block-head">
                <h3>分块与检索</h3>
              </div>
              <p className="ko-sheet__hint">
                这些设置适用于全部知识库。分块参数在新文档入库或手动重建索引时生效；
                检索参数从下次检索起生效。
              </p>
              <div className="ko-sheet__grid">
                <label className="ko-sheet__field">
                  <span>分块大小（字符）</span>
                  <input
                    disabled={loading || saving}
                    max={8192}
                    min={64}
                    onChange={(e) => patch("defaultChunkSize", e.target.value)}
                    placeholder="留空 = 跟随模型推荐"
                    step={20}
                    type="number"
                    value={form.defaultChunkSize}
                  />
                </label>
                <label className="ko-sheet__field">
                  <span>分块重叠（字符）</span>
                  <input
                    disabled={loading || saving}
                    max={8191}
                    min={0}
                    onChange={(e) => patch("defaultChunkOverlap", e.target.value)}
                    placeholder="留空 = 跟随模型推荐"
                    step={10}
                    type="number"
                    value={form.defaultChunkOverlap}
                  />
                </label>
                <label className="ko-sheet__field">
                  <span>每次检索默认返回条数</span>
                  <input
                    disabled={loading || saving}
                    max={20}
                    min={1}
                    onChange={(e) => patch("defaultRetrievalK", e.target.value)}
                    step={1}
                    type="number"
                    value={form.defaultRetrievalK}
                  />
                </label>
                <label className="ko-sheet__field">
                  <span>检索上下文预算（字符）</span>
                  <input
                    disabled={loading || saving}
                    max={50000}
                    min={500}
                    onChange={(e) => patch("defaultContextCharBudget", e.target.value)}
                    step={500}
                    type="number"
                    value={form.defaultContextCharBudget}
                  />
                </label>
              </div>
              <p className="ko-sheet__hint">
                分块大小留空表示跟随向量模型的推荐窗口；检索参数保存后写入所有现存知识库。
              </p>
              <div className="ko-sheet__actions">
                <button
                  className="ko-btn"
                  disabled={loading || saving || rebuilding}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        "会为所有知识库重新排队索引，耗时取决于文档量。现在开始？",
                      )
                    ) {
                      return;
                    }
                    setRebuilding(true);
                    try {
                      const res = await api.reindexAllOwnedKnowledgeBases();
                      notify?.(
                        `已为 ${res.bases ?? 0} 个知识库排队，共 ${res.queued ?? 0} 篇文档`,
                      );
                    } catch (e) {
                      notify?.(e?.message || "重建索引失败");
                    } finally {
                      setRebuilding(false);
                    }
                  }}
                  type="button"
                >
                  {rebuilding ? "正在排队…" : "重建全部知识库索引"}
                </button>
                <small className="ko-meta">
                  新建文档会自动用新分块参数；老文档需要重建才重新切分。
                </small>
              </div>
            </section>
          ) : null}

          {tab === "capabilities" ? (
            <>
              <section className="ko-sheet__block">
                <div className="ko-sheet__block-head">
                  <h3>新库默认能力</h3>
                </div>
                <p className="ko-sheet__hint">
                  只决定新建知识库时这些能力是否默认开启；已有库保持原状，
                  可在库信息里查看/调整。
                </p>
                {[
                  ["defaultVectorEnabled", "语义向量", "关闭后新库只做关键词检索"],
                  ["defaultSummaryEnabled", "自动解析摘要", "导入文档后额外跑摘要任务（消耗模型额度）"],
                  ...(stageAtLeast("1.7.5")
                    ? [
                        ["defaultGraphEnabled", "知识图谱增强", "需要用图谱页「抽取实体」才会产生数据"],
                        ["defaultWikiEnabled", "Wiki 知识页", "按文档生成摘要页，需要配对话模型"],
                      ]
                    : []),
                ].map(([key, label, hint]) => (
                  <label
                    className={`ko-sheet__switch${form[key] ? " is-on" : ""}`}
                    key={key}
                  >
                    <span className="ko-sheet__switch-copy">
                      <strong>{label}</strong>
                      <small>{hint}</small>
                    </span>
                    <input
                      checked={Boolean(form[key])}
                      disabled={loading || saving}
                      onChange={(e) => patch(key, e.target.checked)}
                      type="checkbox"
                    />
                    <span aria-hidden="true" className="ko-sheet__switch-track" />
                  </label>
                ))}
              </section>

              {/*
                OCR 和上面四项不一样：它立刻作用于解析流程，不是「新库默认值」。
                所以单列一块，避免用户以为要新建库才生效。
              */}
              <section className="ko-sheet__block">
                <div className="ko-sheet__block-head">
                  <h3>解析增强（立即生效）</h3>
                </div>
                <label className={`ko-sheet__switch${form.ocrEnabled ? " is-on" : ""}`}>
                  <span className="ko-sheet__switch-copy">
                    <strong>图片与扫描件 OCR</strong>
                    <small>
                      开启后可索引图片；普通 PDF 提取不到文字时自动按页识别。
                      使用「模型」里选的 OCR 视觉模型，没选则跟随对话模型。
                    </small>
                  </span>
                  <input
                    checked={Boolean(form.ocrEnabled)}
                    disabled={loading || saving}
                    onChange={(e) => patch("ocrEnabled", e.target.checked)}
                    type="checkbox"
                  />
                  <span aria-hidden="true" className="ko-sheet__switch-track" />
                </label>
                <p className="ko-sheet__hint">
                  图片和扫描页会发送给当前对话模型提供商。模型不支持图片输入时，
                  OCR 会跳过并保留原本的解析错误，不会把文档标成已索引。
                </p>
              </section>
            </>
          ) : null}
        </div>

        <footer className="ko-sheet__foot">
          <div className="ko-sheet__foot-end">
            <button
              className="ko-btn"
              disabled={saving}
              onClick={() => onClose?.()}
              type="button"
            >
              取消
            </button>
            <button
              className="ko-btn primary"
              disabled={loading || saving}
              onClick={() => void save()}
              type="button"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
