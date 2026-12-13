/**
 * 知识库「能不能用」自检（2026-12-13）。
 *
 * 参照 Octop 的 ReadinessRow / MissingProviderNotice：把"为什么搜不到"拆成
 * 三步，每步给出当前状态、一句人话原因、以及一个能直接点的动作。
 *
 * 三步是真实链路顺序，不按功能清单凑：
 *   1. 有模型     —— 没有向量模型，「语义检索」四个字就是假的；
 *   2. 有索引     —— 有模型但没建索引，检索只会走关键词；
 *   3. 检得到     —— 前两步都绿也可能空手而归（块太大被截断、全是图片、模型不对），
 *                   所以留一次「试检索」当场验，不让人靠猜。
 *
 * 只在有问题或没验过时占地方；三步全绿收成一行，不挡正文。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { api } from "./kb-api.js";

const STATE_LABEL = {
  ready: "就绪",
  warn: "待处理",
  error: "不可用",
  empty: "未开始",
  unknown: "未验证",
};

function Row({ state, title, detail, action, children }) {
  return (
    <li className={`ko-ready__row is-${state}`}>
      <span className="ko-ready__dot" aria-hidden="true" />
      <div className="ko-ready__copy">
        <strong>
          {title}
          <span className="ko-ready__state">{STATE_LABEL[state] || ""}</span>
        </strong>
        {detail ? <small>{detail}</small> : null}
        {children}
      </div>
      {action ? (
        <button
          className={`ko-btn${state === "error" ? " primary" : ""}`}
          disabled={action.disabled}
          onClick={action.onClick}
          type="button"
        >
          {action.label}
        </button>
      ) : null}
    </li>
  );
}

export default function KnowledgeReadiness({
  base,
  docCount = 0,
  probeQuery = "",
  onOpenSettings,
  onRebuild,
  onUpload,
}) {
  const [probe, setProbe] = useState({ state: "idle", hits: 0, error: "" });
  // 全绿时默认收成一行；点「详情」才展开（expanded=true）。
  const [expanded, setExpanded] = useState(false);

  const kbId = base?.id || "";

  // 换库或改完设置要重测：旧结论（尤其是"能搜到 N 条"）不能带到新配置上。
  useEffect(() => {
    setProbe({ state: "idle", hits: 0, error: "" });
  }, [kbId, base?.embeddingModel, base?.embeddingModelRef, base?.vectorEnabled, docCount]);

  const vectorEnabled = base?.vectorEnabled !== false;
  const modelRef = String(base?.embeddingModelRef || base?.embeddingModel || "").trim();
  const embedded = Number(base?.embeddedChunks || 0);
  const total = Number(base?.totalChunks || 0);
  const indexed = docCount > 0 && (base?.vectorized === true || (total > 0 && embedded >= total));

  const modelRow = useMemo(() => {
    if (!vectorEnabled) {
      return {
        state: "warn",
        title: "语义向量已关闭",
        detail: "当前只能用关键词命中；同义改写、口语化提问都会搜不到。想恢复请到「库设置」打开。",
        action: { label: "去开启", onClick: () => onOpenSettings?.(base) },
      };
    }
    if (!modelRef) {
      return {
        state: "error",
        title: "没有绑定向量模型",
        detail: "没有模型就没有向量索引，检索会静默退化成关键词。先选一个模型，再建索引。",
        action: { label: "选模型", onClick: () => onOpenSettings?.(base) },
      };
    }
    return {
      state: "ready",
      title: "向量模型",
      detail: modelRef,
    };
  }, [base, modelRef, onOpenSettings, vectorEnabled]);

  const indexRow = useMemo(() => {
    if (docCount === 0) {
      return {
        state: "empty",
        title: "还没有文档",
        detail: "上传或导入一个文件夹，索引完成后这里会自动变绿。",
        action: onUpload ? { label: "上传文档", onClick: onUpload } : null,
      };
    }
    if (!vectorEnabled) {
      return {
        state: "warn",
        title: "仅关键词索引",
        detail: `库内 ${docCount} 篇文档，按当前设置不建向量。`,
      };
    }
    if (!indexed) {
      const pct = total > 0 ? Math.round((embedded / total) * 100) : 0;
      return {
        state: "warn",
        title: embedded > 0 ? "向量索引未完成" : "尚未建立向量索引",
        detail:
          embedded > 0
            ? `已嵌入 ${embedded}/${total} 块（${pct}%），缺 ${Number(
                base?.missingEmbeddingChunks || 0,
              )} 块。`
            : `库内 ${docCount} 篇文档还没按向量模型切块入库。`,
        action: onRebuild
          ? { label: embedded > 0 ? "继续建索引" : "建立索引", onClick: () => onRebuild(base) }
          : null,
      };
    }
    return {
      state: "ready",
      title: "索引",
      detail: `${docCount} 篇 · ${total || embedded || 0} 块`,
    };
  }, [base, docCount, embedded, indexed, onRebuild, onUpload, total, vectorEnabled]);

  const runProbe = useCallback(async () => {
    if (!kbId) return;
    const query = String(probeQuery || "").trim();
    if (!query) {
      setProbe({ state: "error", hits: 0, error: "库里还没有可用来试的文档" });
      return;
    }
    setProbe({ state: "running", hits: 0, error: "" });
    try {
      // 用第一篇文档的标题当查询词：它一定在库里（标题也在分块里），
      // 搜不到就说明链路某处断了，而不是"这个词本来就没有"。
      const res = await api.searchOwnedKnowledge(kbId, { query, mode: "hybrid", topK: 5 });
      const hits = Array.isArray(res?.items) ? res.items.length : 0;
      setProbe({ state: hits ? "done" : "miss", hits, error: "" });
    } catch (e) {
      setProbe({ state: "fail", hits: 0, error: e?.message || "检索接口报错" });
    }
  }, [kbId, probeQuery]);

  const probeRow = useMemo(() => {
    if (probe.state === "running") {
      return { state: "unknown", title: "试检索", detail: "正在用库内文档标题查一次…" };
    }
    if (probe.state === "done") {
      return { state: "ready", title: "试检索", detail: `命中 ${probe.hits} 条` };
    }
    if (probe.state === "miss") {
      return {
        state: "error",
        title: "搜不到已有内容",
        detail:
          "用库内文档标题都搜不到，通常有三种原因：索引没建完、块大小超出模型窗口（约 3/4 正文没进向量）、或模型与文档语言不匹配。先看「库设置 → 高级 → 分块参数」。",
        action: { label: "看分块参数", onClick: () => onOpenSettings?.(base) },
      };
    }
    if (probe.state === "fail") {
      return {
        state: "error",
        title: "试检索失败",
        detail: probe.error,
        action: { label: "再试一次", onClick: runProbe },
      };
    }
    return {
      state: "unknown",
      title: "还没验证过",
      detail: probeQuery
        ? `用「${String(probeQuery).slice(0, 18)}」查一次，确认真的能搜到。`
        : "库里还没有可用标题做试检索。",
      action: probeQuery ? { label: "试检索", onClick: runProbe } : null,
    };
  }, [base, onOpenSettings, probe, probeQuery, runProbe]);

  const rows = [modelRow, indexRow, probeRow];
  const blocking = rows.some((r) => r.state === "error" || r.state === "warn" || r.state === "empty");
  const worst =
    rows.find((r) => r.state === "error") ||
    rows.find((r) => r.state === "warn") ||
    rows.find((r) => r.state === "empty") ||
    { state: "ready", title: "检索链路" };
  const primaryAction = rows.find((r) => r.action)?.action || null;
  const summary = blocking
    ? `${worst.title}${worst.detail ? `｜${String(worst.detail).split("。")[0]}` : ""}`
    : probe.state === "done"
      ? "检索链路就绪，试检索已命中"
      : "模型与索引就绪，可试检索确认";

  // 2026-12-13 瘦身：原来整块占满一行三栏，把文档列表挤到第二屏，右侧还挂一个
  // 「知识健康度 100」重复表达同一件事。现在常态只有一行：状态点 + 一句结论 +
  // 三个状态胶囊 + 一个主操作，细节收进「详情」。
  return (
    <div className={`ko-ready is-compact${blocking ? " has-issue" : ""}`} data-testid="ko-readiness">
      <span className={`ko-ready__dot is-${worst.state}`} aria-hidden="true" />
      <span
        className="ko-ready__summary"
        title={rows.map((r) => `${r.title}：${r.detail || ""}`).join("\n")}
      >
        {summary}
      </span>
      <span className="ko-ready__chips">
        {rows.map((row) => (
          <span key={row.title} className={`ko-ready__chip is-${row.state}`}>
            {row.title}
          </span>
        ))}
      </span>
      {!expanded && blocking && primaryAction ? (
        <button
          className="ko-btn"
          disabled={primaryAction.disabled}
          onClick={primaryAction.onClick}
          type="button"
        >
          {primaryAction.label}
        </button>
      ) : null}
      <button className="ko-link-btn" onClick={() => setExpanded(!expanded)} type="button">
        {expanded ? "收起" : "详情"}
      </button>
      {expanded ? (
        <ul className="ko-ready__list">
          {rows.map((row) => (
            <Row key={row.title} {...row} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
