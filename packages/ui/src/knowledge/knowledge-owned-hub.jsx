/* eslint-disable max-lines -- 知识库 Hub 与洞察保持同一布局文件，避免拆分后共享状态和菜单逻辑漂移。 */
import React, { useEffect, useMemo, useRef, useState } from "react";

import { setPendingAttachKnowledgeBaseId } from "./pendingAttachKnowledgeBase.js";
import { requestChatNavigation } from "@/lib/knowledgeNavigation.js";
import {
  isDefaultOpenBase,
  onDefaultOpenBasesChange,
  readDefaultOpenBaseIds,
  toggleDefaultOpenBase,
} from "./defaultOpenKnowledgeBases.js";

/** 知识库首页视图偏好（卡片 / 表格）的持久化键。 */
const KO_HUB_VIEW_KEY = "zcode-knowledge-hub-view";
import { createPortal } from "react-dom";
import {
  BookOpen,
  Database,
  Ellipsis,
  FileText,
  HardDrive,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plus,
  Search,
  Share2,
  Sparkles,
  Trash2,
  TrendingUp,
} from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "./kb-api.js";
import { kbActivityLabel, kbActivityRelativeTime } from "./knowledge-owned-activity.js";
import { KB_UI_PLACEHOLDERS, kbSearchShortcutLabel } from "./knowledge-owned-placeholders.js";
import {
  LIST_PAGE_SIZE_OPTIONS,
  paginateItems,
  readStoredPageSize,
  writeStoredPageSize,
} from "./list-pager.js";

const OWNED_KB_PAGE_SIZE_KEY = "evopanel_owned_knowledge_page_size";

export function KnowledgeHero({ busy, onCreate, primaryAction = true }) {
  return (
    <header className="ko-hero">
      <div className="ko-hero__copy">
        <h1 data-testid="ko-page-title">知识库</h1>
        <p className="ko-hero__sub">
          把会被反复使用的资料放进来，让员工回答时有据可查。上传后先验证检索结果，再绑定到员工或任务。
        </p>
      </div>
      <div className="ko-hero__right">
        <div className="ko-actions">
          <button
            className={`ko-btn ${primaryAction ? "primary" : "ghost"}`}
            disabled={busy}
            onClick={onCreate}
            type="button"
          >
            新建知识库
          </button>
        </div>
      </div>
    </header>
  );
}

export function KnowledgeSearch({ value, onChange, onFocusAsk }) {
  const inputRef = useRef(null);
  const shortcut = useMemo(() => kbSearchShortcutLabel(), []);

  useEffect(() => {
    const onKey = (e) => {
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod || String(e.key).toLowerCase() !== "k") return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="ko-search-hero">
      <Search aria-hidden="true" className="ko-search-hero__icon" size={18} />
      <input
        aria-label="搜索知识库"
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocusAsk}
        placeholder="搜索知识库名称、描述…"
        ref={inputRef}
        type="search"
        value={value}
      />
      <kbd className="ko-search-hero__kbd">{shortcut}</kbd>
    </div>
  );
}

function StatCard({ icon: Icon, label, value, hint }) {
  return (
    <div className="ko-stat-card">
      <div className="ko-stat-card__icon" aria-hidden="true">
        <Icon size={18} />
      </div>
      <div className="ko-stat-card__body">
        <span className="ko-stat-card__label">{label}</span>
        <strong className="ko-stat-card__value">{value}</strong>
        {hint ? <span className="ko-stat-card__hint">{hint}</span> : null}
      </div>
    </div>
  );
}

export function KnowledgeStats({ bases, docCounts }) {
  const summary = useMemo(() => {
    return (bases || []).reduce(
      (acc, base) => {
        const health = base.documentHealth || {};
        acc.total += Number(docCounts?.[base.id] ?? base.documentCount ?? 0) || 0;
        acc.ready += Number(health.ready) || 0;
        acc.processing += (Number(health.pending) || 0) + (Number(health.processing) || 0);
        acc.failed += Number(health.failed) || 0;
        acc.vectorDegraded += Number(health.vectorDegraded) || 0;
        return acc;
      },
      { total: 0, ready: 0, processing: 0, failed: 0, vectorDegraded: 0 },
    );
  }, [bases, docCounts]);
  const health = summary.total ? Math.round((summary.ready / summary.total) * 100) : 0;
  const healthHint = summary.failed
    ? `${summary.failed} 个文档需要处理`
    : summary.processing
      ? `${summary.processing} 个文档正在索引`
      : summary.vectorDegraded
        ? `${summary.vectorDegraded} 个仅关键词`
        : summary.total
          ? "全部文档可检索"
          : "上传资料后开始计算";

  return (
    <div className="ko-stats" data-testid="ko-stats">
      <StatCard icon={Database} label="知识库" value={bases?.length ?? 0} hint="按用途组织资料" />
      <StatCard
        icon={FileText}
        label="文档总量"
        value={summary.total}
        hint={`${summary.ready} 个可检索`}
      />
      <StatCard
        icon={HardDrive}
        label="处理中"
        value={summary.processing}
        hint={summary.failed ? `${summary.failed} 个失败` : "等待完成"}
      />
      <StatCard icon={Sparkles} label="可用度" value={`${health}%`} hint={healthHint} />
    </div>
  );
}

function KnowledgeListItemMenu({
  base,
  busy,
  onClose,
  onOpen,
  onDelete,
  onSettings,
  onRevealDir,
  onToggleHidden,
  className,
  style,
  menuRef,
}) {
  return (
    <div className={className} ref={menuRef} role="menu" style={style}>
      <button
        onClick={() => {
          onClose();
          onOpen(base.id);
        }}
        role="menuitem"
        type="button"
      >
        打开
      </button>
      <button
        disabled={busy}
        onClick={() => {
          onClose();
          onSettings?.(base);
        }}
        role="menuitem"
        type="button"
      >
        设置
      </button>
      {base.resolvedStorageDir ? (
        <button
          onClick={() => {
            onClose();
            onRevealDir?.(base);
          }}
          role="menuitem"
          type="button"
        >
          打开所在目录
        </button>
      ) : null}
      {base.builtin ? null : (
        <button
          disabled={busy}
          onClick={() => {
            onClose();
            onDelete(base.id, base.name);
          }}
          role="menuitem"
          type="button"
        >
          删除
        </button>
      )}
      {base.builtin ? (
        <button
          disabled={busy}
          onClick={() => {
            onClose();
            onToggleHidden?.(base, !base.hidden);
          }}
          role="menuitem"
          type="button"
        >
          {base.hidden ? "恢复显示" : "停用（隐藏）"}
        </button>
      ) : null}
    </div>
  );
}

function KnowledgeListItem({
  base,
  docCount,
  busy,
  onOpen,
  onDelete,
  onSettings,
  onRevealDir,
  onToggleHidden,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  /** null = anchor to ⋯; {x,y} = viewport coords via portal (right-click) */
  const [menuPos, setMenuPos] = useState(null);
  const menuRef = useRef(null);
  const portalMenuRef = useRef(null);

  const closeMenu = () => {
    setMenuOpen(false);
    setMenuPos(null);
  };

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDoc = (e) => {
      const t = e.target;
      if (menuRef.current?.contains(t) || portalMenuRef.current?.contains(t)) return;
      closeMenu();
    };
    const onKey = (e) => {
      if (e.key === "Escape") closeMenu();
    };
    // Capture phase so we close before other handlers; skip the opening right-click.
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", closeMenu, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", closeMenu, true);
    };
  }, [menuOpen]);

  const health = base.documentHealth || {};
  const total = Number(docCount ?? base.documentCount ?? 0) || 0;
  const failed = Number(health.failed) || 0;
  const processing = (Number(health.pending) || 0) + (Number(health.processing) || 0);
  const ready = Number(health.ready) || 0;
  const vectorDegraded = Number(health.vectorDegraded) || 0;
  const keywordOnly = base.vectorEnabled === false;
  const status = failed
    ? "attention"
    : processing
      ? "processing"
      : total && ready === total
        ? keywordOnly || vectorDegraded
          ? "degraded"
          : "ready"
        : "empty";
  const statusLabel = failed
    ? `${failed} 个文档失败`
    : processing
      ? `${processing} 个文档处理中`
      : keywordOnly
        ? `${ready} 个文档可检索（仅关键词）`
        : vectorDegraded
          ? `${ready} 个可检索 · ${vectorDegraded} 个语义降级`
          : total
            ? `${ready} 个文档可检索`
            : "等待上传资料";

  const openMenuAt = (clientX, clientY) => {
    const pad = 8;
    const w = 148;
    const h = 220;
    const x = Math.min(Math.max(pad, clientX), window.innerWidth - w - pad);
    const y = Math.min(Math.max(pad, clientY), window.innerHeight - h - pad);
    setMenuPos({ x, y });
    setMenuOpen(true);
  };

  const menuProps = {
    base,
    busy,
    onClose: closeMenu,
    onOpen,
    onDelete,
    onSettings,
    onRevealDir,
    onToggleHidden,
  };

  return (
    <li
      className="ko-data-list__item"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenuAt(e.clientX, e.clientY);
      }}
    >
      <button className="ko-data-list__main" onClick={() => onOpen(base.id)} type="button">
        <div className="ko-data-list__icon" aria-hidden="true">
          <BookOpen size={18} />
        </div>
        <div className="ko-data-list__copy">
          <div className="ko-data-list__title-row">
            <strong>{base.name}</strong>
            {base.builtin ? <span className="ko-badge is-builtin">内置</span> : null}
            {base.hidden ? <span className="ko-badge is-hidden">已停用</span> : null}
            <span className={`ko-status-dot is-${status}`} title={statusLabel} />
          </div>
          <span className="ko-data-list__desc">
            {base.description || "本地资料库 · 上传后可检索、问答和阅读"}
          </span>
          <span className={`ko-data-list__health is-${status}`}>
            {status === "attention"
              ? "需要处理失败文档"
              : status === "processing"
                ? "资料正在建立索引"
                : status === "empty"
                  ? "下一步：上传第一份资料"
                  : status === "degraded"
                    ? keywordOnly
                      ? "仅关键词检索（已关闭向量）"
                      : "可以搜索；语义检索已降级"
                    : "可以开始检索文档"}
          </span>
        </div>
        <div className="ko-data-list__meta">
          <span>{docCount != null ? `${docCount} 文档` : "—"}</span>
          <span>
            {keywordOnly
              ? "仅关键词"
              : base.embeddingModelRef || base.embeddingModel
                ? String(base.embeddingModelRef || base.embeddingModel).replace(/^BAAI\//, "")
                : base.embeddingMode === "local"
                  ? "本地嵌入"
                  : "云端嵌入"}
          </span>
          <span>{base.updatedAt ? formatShortDate(base.updatedAt) : "—"}</span>
        </div>
      </button>
      <div className="ko-data-list__menu" ref={menuRef}>
        <button
          aria-label="更多操作"
          className="ko-icon-btn"
          onClick={(e) => {
            e.stopPropagation();
            if (menuOpen && !menuPos) {
              closeMenu();
              return;
            }
            setMenuPos(null);
            setMenuOpen(true);
          }}
          type="button"
        >
          <Ellipsis size={16} />
        </button>
        {menuOpen && !menuPos ? (
          <KnowledgeListItemMenu {...menuProps} className="ko-data-list__dropdown" />
        ) : null}
      </div>
      {menuOpen && menuPos
        ? createPortal(
            <KnowledgeListItemMenu
              {...menuProps}
              className="ko-data-list__dropdown is-context"
              menuRef={portalMenuRef}
              style={{
                position: "fixed",
                left: menuPos.x,
                top: menuPos.y,
                right: "auto",
                zIndex: 10000,
              }}
            />,
            document.body,
          )
        : null}
    </li>
  );
}

function formatShortDate(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  } catch {
    return "—";
  }
}

/**
 * 把库挂进当前会话：登记库 id，再切回对话主视图。
 *
 * 卡片和列表两个视图共用这一条路径。登记走 `pendingAttachKnowledgeBase` 单例，
 * 对话页（`SessionPane`）订阅到（或重挂载时 consume）之后把 `knowledgeEnabled`
 * 打开、把该库塞进 `knowledgeSelectedIds`，那一轮的检索范围才真的收窄到它。
 * 登记必须先于切视图：切换后 SessionPane 立即挂载并消费，顺序反了就丢了。
 */
function attachBaseToChat(base) {
  const knowledgeBaseId = String(base?.id || "");
  // 没有 id 就没有可挂的东西，别把用户白跳一次视图。
  if (!knowledgeBaseId) return;
  setPendingAttachKnowledgeBaseId(knowledgeBaseId);
  requestChatNavigation();
}

export function KnowledgeList({
  bases,
  docCounts,
  busy,
  onOpen,
  onDelete,
  onSettings,
  onRevealDir,
  onToggleHidden,
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => readStoredPageSize(OWNED_KB_PAGE_SIZE_KEY));
  const baseKey = (bases || []).map((b) => b.id).join("|");
  /** 默认挂载列表：订阅变化，保证在卡片菜单里改完后表格徽章同步。 */
  const [defaultOpenIds, setDefaultOpenIds] = useState(() => readDefaultOpenBaseIds());
  useEffect(() => {
    setDefaultOpenIds(readDefaultOpenBaseIds());
    return onDefaultOpenBasesChange(setDefaultOpenIds);
  }, []);

  useEffect(() => {
    setPage(1);
  }, [baseKey]);

  if (!bases?.length) {
    return <div className="ko-empty">没有匹配的知识库</div>;
  }

  const paged = paginateItems(bases, page, pageSize);
  const pageNo = paged.page;
  const pageCount = paged.pageCount;

  return (
    <>
      {/*
        表格视图对齐 Octop 的知识库表格：真正的表头 + 固定列，行尾放图标操作。
        之前是「列表式」——每行只堆名称和统计，操作藏在「⋯」菜单里，扫一眼看不出
        一共有哪些库、各有多少文档、用的什么向量模型。改成列之后一眼可横向对比。
      */}
      <div className="ko-kb-table-wrap">
        <table className="ko-kb-table" data-testid="ko-base-grid">
          <colgroup>
            <col />
            <col />
            <col className="is-num" />
            <col className="is-model" />
            <col className="is-time" />
            <col className="is-actions" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">名称</th>
              <th scope="col">描述</th>
              <th className="is-num" scope="col">
                文档数
              </th>
              <th className="is-model" scope="col">
                向量模型
              </th>
              <th className="is-time" scope="col">
                更新时间
              </th>
              <th className="is-actions" scope="col">
                操作
              </th>
            </tr>
          </thead>
          <tbody>
            {paged.items.map((b) => {
              const builtin = Boolean(
                b?.builtin || b?.isBuiltin || String(b?.id || "").startsWith("kb_builtin"),
              );
              const total = Number(docCounts?.[b.id] ?? b?.documentCount ?? 0) || 0;
              return (
                <tr
                  key={b.id}
                  onClick={() => onOpen?.(b.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") onOpen?.(b.id);
                  }}
                  tabIndex={0}
                >
                  <td className="is-name">
                    <span className="ko-kb-table__icon" aria-hidden="true">
                      <BookOpen size={15} />
                    </span>
                    <span className="ko-kb-table__name" title={b.name}>
                      {b.name || "未命名知识库"}
                    </span>
                    {builtin ? <span className="ko-kb-badge">内置</span> : null}
                    {defaultOpenIds.includes(b.id) ? (
                      <span className="ko-kb-badge is-default" title="新会话默认挂载这个库">
                        默认
                      </span>
                    ) : null}
                  </td>
                  <td className="is-desc" title={b.description || ""}>
                    {b.description || "暂无描述"}
                  </td>
                  <td className="is-num">{total}</td>
                  <td className="is-model" title={b.embeddingModel || ""}>
                    {b.embeddingModel || "—"}
                  </td>
                  <td className="is-time">{b.updatedAt ? formatShortDate(b.updatedAt) : "—"}</td>
                  <td className="is-actions">
                    <div
                      className="ko-kb-table__ops"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        aria-label="添加到会话"
                        className="ko-kb-table__op"
                        disabled={busy}
                        onClick={() => attachBaseToChat(b)}
                        title="添加到会话"
                        type="button"
                      >
                        <MessageSquarePlus size={14} />
                      </button>
                      <button
                        aria-label="编辑"
                        className="ko-kb-table__op"
                        disabled={busy}
                        onClick={() => onSettings?.(b)}
                        title="编辑"
                        type="button"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        aria-label="删除"
                        className="ko-kb-table__op is-danger"
                        disabled={busy || builtin}
                        onClick={() => {
                          if (builtin) return;
                          onDelete?.(b.id, b.name);
                        }}
                        title={builtin ? "内置知识库随版本自动同步，不能删除" : "删除"}
                        type="button"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paged.total > 0 ? (
        <div className="kb-list-pager-wrap">
          <div className="ef-list-pager" data-ef-list-pager role="navigation" aria-label="列表分页">
            <span className="ef-list-pager-meta">
              共 {paged.total} 个 · 第 {paged.from}–{paged.to} 个
            </span>
            <label className="ef-list-pager-size">
              <span className="ef-list-pager-size-label">每页</span>
              <select
                aria-label="每页条数"
                value={pageSize}
                onChange={(e) => {
                  const next = Number(e.target.value) || 20;
                  setPageSize(next);
                  setPage(1);
                  writeStoredPageSize(OWNED_KB_PAGE_SIZE_KEY, next);
                }}
              >
                {LIST_PAGE_SIZE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <div className="ef-list-pager-nav">
              <button
                type="button"
                className="ef-list-pager-btn"
                disabled={pageNo <= 1}
                onClick={() => setPage(pageNo - 1)}
              >
                上一页
              </button>
              <span className="ef-list-pager-cur">
                {pageNo} / {pageCount}
              </span>
              <button
                type="button"
                className="ef-list-pager-btn"
                disabled={pageNo >= pageCount}
                onClick={() => setPage(pageNo + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function InsightHealth({ score, label, hints, tone }) {
  return (
    <section className={`ko-insight-card ko-insight-card--health is-${tone || "ok"}`}>
      <header className="ko-insight-card__head">
        <Sparkles size={16} aria-hidden="true" />
        <h3>健康度</h3>
      </header>
      <div className="ko-insight-health">
        <strong>{score}%</strong>
        <span>{label}</span>
      </div>
      <ul className="ko-insight-hints">
        {(hints || []).map((h, i) => (
          <li key={`${h}-${i}`} className={`ko-insight-hint is-${h.kind || "ok"}`}>
            {h.text}
          </li>
        ))}
      </ul>
    </section>
  );
}

function InsightTrend({ data }) {
  return (
    <section className="ko-insight-card">
      <header className="ko-insight-card__head">
        <TrendingUp size={16} aria-hidden="true" />
        <h3>访问趋势</h3>
      </header>
      <div className="ko-insight-chart">
        <ResponsiveContainer width="100%" height={120}>
          <AreaChart data={data || []}>
            <defs>
              <linearGradient id="koTrendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--kb-blue)" stopOpacity={0.45} />
                <stop offset="100%" stopColor="var(--kb-blue)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <XAxis dataKey="day" hide />
            <YAxis hide domain={[0, "dataMax + 4"]} />
            <Tooltip
              contentStyle={{
                background: "var(--kb-card-bg)",
                border: "1px solid var(--kb-border)",
                borderRadius: 8,
                fontSize: 12,
                color: "var(--kb-text-primary)",
              }}
              labelStyle={{ color: "var(--kb-text-secondary)" }}
            />
            <Area
              type="monotone"
              dataKey="visits"
              stroke="var(--kb-blue)"
              fill="url(#koTrendFill)"
              strokeWidth={2}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function InsightAssistant({ prompts, onPrompt }) {
  return (
    <section className="ko-insight-card">
      <header className="ko-insight-card__head">
        <Sparkles size={16} aria-hidden="true" />
        <h3>智能助手</h3>
      </header>
      <p className="ko-insight-assistant__hint">快捷提问将跳转到库内「问 AI」</p>
      <div className="ko-insight-assistant__actions">
        {(prompts || []).map((p) => (
          <button className="ko-btn ghost" key={p} onClick={() => onPrompt(p)} type="button">
            {p}
          </button>
        ))}
      </div>
    </section>
  );
}

function InsightActivity({ items, onOpen }) {
  return (
    <section className="ko-insight-card" data-testid="ko-hub-activity">
      <header className="ko-insight-card__head">
        <TrendingUp size={16} aria-hidden="true" />
        <h3>最近活动</h3>
      </header>
      {items?.length ? (
        <ul className="ko-activity-list">
          {items.map((a) => (
            <li key={a.id}>
              <button
                className="ko-activity-list__btn"
                onClick={() => a.kbId && onOpen?.(a.kbId)}
                type="button"
              >
                <span className="ko-activity-list__action">{kbActivityLabel(a.action)}</span>
                <span className="ko-activity-list__title">{a.title || "—"}</span>
                <span className="ko-activity-list__time">
                  {kbActivityRelativeTime(a.createdAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ko-meta">暂无操作记录</p>
      )}
    </section>
  );
}

export function KnowledgeInsights({ onAssistantPrompt, onOpen, activities, bases }) {
  // Aggregate real health across all bases instead of using the hard-coded
  // `KB_UI_PLACEHOLDERS.healthScore` (which used to show 86 / 92 even when
  // the banner said "失败 432").
  const agg = useMemo(() => aggregateBasesHealth(bases || []), [bases]);
  const trend = (KB_UI_PLACEHOLDERS && KB_UI_PLACEHOLDERS.visitTrend) || [];
  const prompts = (KB_UI_PLACEHOLDERS && KB_UI_PLACEHOLDERS.assistantPrompts) || [];
  return (
    <aside className="ko-insights" data-testid="ko-insights">
      <InsightHealth score={agg.score} label={agg.label} hints={agg.hints} tone={agg.tone} />
      <InsightTrend data={trend} />
      <InsightActivity items={activities} onOpen={onOpen} />
      <InsightAssistant prompts={prompts} onPrompt={onAssistantPrompt} />
    </aside>
  );
}

function KnowledgeBaseCard({ base, docCount, busy, onOpen, onSettings, onDelete }) {
  const name = String(base?.name || "未命名知识库");
  const total = Number(docCount ?? base?.documentCount ?? 0) || 0;
  const shortId = String(base?.id || "").slice(-6).toUpperCase();
  const dateText = base?.updatedAt ? " · " + formatShortDate(base.updatedAt) : "";
  const isBuiltin = Boolean(base?.builtin || base?.isBuiltin || String(base?.id || "").startsWith("kb_builtin"));
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /**
   * 默认挂载（对标 Octop `default_open`）。
   *
   * 标了它的库会在新会话的知识库范围里预勾选，用户不用每次手动点。状态存在
   * 本地偏好里，卡片订阅变化以保持和库设置面板同步。
   */
  const [defaultOpen, setDefaultOpenState] = useState(() => isDefaultOpenBase(base?.id));
  useEffect(() => {
    setDefaultOpenState(isDefaultOpenBase(base?.id));
    return onDefaultOpenBasesChange(() => {
      setDefaultOpenState(isDefaultOpenBase(base?.id));
    });
  }, [base?.id]);
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(String(base?.id || ""));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  return (
    <article
      className="ko-kb-card is-clickable"
      data-testid="ko-kb-card"
      onClick={() => onOpen?.(base.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen?.(base.id);
        }
      }}
      role="button"
      tabIndex={0}
    >
      <header className="ko-kb-card__head">
        <span className="ko-kb-card__icon" aria-hidden="true">
          <BookOpen size={18} />
        </span>
        <div className="ko-kb-card__titles">
          <strong title={name}>{name}</strong>
          {isBuiltin ? <span className="ko-kb-badge">内置</span> : null}
          {defaultOpen ? (
            <span className="ko-kb-badge is-default" title="新会话默认挂载这个库">
              默认
            </span>
          ) : null}
        </div>
        <div className="ko-kb-card__more">
          <button
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label="更多操作"
            className="ko-kb-card__more-btn"
            onClick={(event) => {
              event.stopPropagation();
              setMenuOpen((open) => !open);
            }}
            type="button"
          >
            <Ellipsis size={16} />
          </button>
          {menuOpen ? (
            <div
              className="ko-kb-card__menu"
              onClick={(event) => event.stopPropagation()}
              role="menu"
            >
              <button
                onClick={() => {
                  setMenuOpen(false);
                  attachBaseToChat(base);
                }}
                role="menuitem"
                type="button"
              >
                <Plus size={14} />
                添加到会话
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setMenuOpen(false);
                  onSettings?.(base);
                }}
                role="menuitem"
                type="button"
              >
                <Pencil size={14} />
                编辑
              </button>
              {/*
                默认挂载开关（对标 Octop `default_open`）。放在菜单里而不是
                卡片按钮区：这是低频设置，占用卡片底栏会把「添加到会话」挤走。
              */}
              <button
                onClick={() => {
                  setMenuOpen(false);
                  toggleDefaultOpenBase(base?.id);
                }}
                role="menuitem"
                type="button"
              >
                <Pin size={14} />
                {defaultOpen ? "取消默认挂载" : "设为默认挂载"}
              </button>
              {/*
                删除对**所有**库都列出来，保证菜单结构恒定为三项。
                内置库（Reactor 用户指南这类随版本同步的库）不发删除请求，
                改为置灰 + 说明，否则用户点下去没反应，会以为菜单坏了。
              */}
              <button
                className="is-danger"
                disabled={busy || isBuiltin}
                onClick={() => {
                  setMenuOpen(false);
                  if (isBuiltin) return;
                  onDelete?.(base.id, base.name);
                }}
                role="menuitem"
                title={isBuiltin ? "内置知识库随版本自动同步，不能删除" : undefined}
                type="button"
              >
                <Trash2 size={14} />
                删除
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="ko-kb-card__meta">
        {isBuiltin ? null : (
          <>
            <span>
              知识库 ID <code>{shortId || "—"}</code>
            </span>
            <button
              className="ko-link"
              onClick={(event) => {
                event.stopPropagation();
                void copyId();
              }}
              type="button"
            >
              {copied ? "已复制" : "复制"}
            </button>
          </>
        )}
      </div>
      <p className="ko-kb-card__desc">{base?.description || "暂无描述"}</p>
      <footer className="ko-kb-card__foot">
        <span className="ko-kb-card__stat">
          {total} 个文档
          {dateText}
        </span>
        <span className="ko-kb-card__actions">
          <button
            aria-label="知识图谱"
            className="ko-kb-card__iconbtn"
            onClick={(event) => {
              event.stopPropagation();
              onOpen?.(base.id);
            }}
            title="知识图谱"
            type="button"
          >
            <Share2 size={16} />
          </button>
          <button
            className="ko-btn ko-kb-card__open"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              attachBaseToChat(base);
            }}
            type="button"
          >
            添加到会话
          </button>
        </span>
      </footer>
    </article>
  );
}

/**
 * 知识库首页（2026-12-13 重做，对标 Octop）。
 *
 * 删掉了原来的四张统计卡、右侧「健康度 / 访问趋势 / 最近活动 / 智能助手」栏和分页条：
 * 首页要回答的是「有哪些库、进去看哪个」，不是给运营看报表。统计数字在库里都有，
 * 快捷提问指向的「问 AI」也早已下线，留着只是噪音。
 */
export function KnowledgeHubLayout({
  busy,
  loading,
  bases,
  filteredBases,
  docCounts,
  listFilter,
  onFilterChange,
  onCreate,
  onOpen,
  onDelete,
  onSettings,
  onOpenSettings,
  onRevealDir,
  onToggleHidden,
}) {
  // 视图偏好记住（对齐 Octop 的 loadStoredView）：切到表格核对完状态，
  // 下次进来不该又退回卡片。读写都兜住异常——localStorage 在隐私模式会抛，
  // 不能让一个偏好项把整页打挂。
  const [view, setView] = useState(() => {
    try {
      return window.localStorage.getItem(KO_HUB_VIEW_KEY) === "list" ? "list" : "card";
    } catch {
      return "card";
    }
  });
  const changeView = (next) => {
    setView(next);
    try {
      window.localStorage.setItem(KO_HUB_VIEW_KEY, next);
    } catch {
      /* 存不下就算了，不影响当前会话内的切换 */
    }
  };
  const list = filteredBases || bases || [];

  return (
    <div className="ko-hub">
      <header className="ko-hub__head">
        <div className="ko-hub__head-copy">
          <h1>知识库</h1>
          <p>把会被反复使用的资料放进来，回答时有据可查。上传后先验证检索结果，再绑定到员工或任务。</p>
        </div>
        <div className="ko-hub__head-actions">
          <button className="ko-btn primary" disabled={busy} onClick={onCreate} type="button">
            + 创建知识库
          </button>
          <button className="ko-btn" onClick={onOpenSettings} type="button">
            知识库设置
          </button>
        </div>
      </header>

      <div className="ko-hub__bar">
        <span className="ko-hub__count">共 {bases.length} 个知识库</span>
        <div className="ko-hub__bar-right">
          <KnowledgeSearch value={listFilter} onChange={onFilterChange} />
          <div className="ko-seg" role="tablist" aria-label="知识库展示方式">
            {[
              { id: "card", label: "卡片" },
              { id: "table", label: "表格" },
            ].map((item) => (
              <button
                aria-selected={view === item.id}
                className={view === item.id ? "is-active" : ""}
                key={item.id}
                onClick={() => changeView(item.id)}
                role="tab"
                type="button"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="ko-empty">加载中…</div>
      ) : bases.length ? (
        view === "card" ? (
          <div className="ko-kb-grid">
            {list.map((base) => (
              <KnowledgeBaseCard
                base={base}
                busy={busy}
                docCount={docCounts?.[base.id]}
                key={base.id}
                onDelete={onDelete}
                onOpen={onOpen}
                onSettings={onSettings}
              />
            ))}
          </div>
        ) : (
          <KnowledgeList
            bases={list}
            busy={busy}
            docCounts={docCounts}
            onDelete={onDelete}
            onOpen={onOpen}
            onRevealDir={onRevealDir}
            onSettings={onSettings}
            onToggleHidden={onToggleHidden}
          />
        )
      ) : (
        <div className="ko-empty-hero">
          <div className="ko-empty-hero__copy">
            <div className="ko-empty-hero__icon" aria-hidden="true">
              <BookOpen size={24} />
            </div>
            <h2>把资料变成可检索、可引用的知识</h2>
            <p>新建知识库后上传 Markdown / PDF / Office。先验证检索结果，再绑定到员工或任务。</p>
            <button className="ko-btn primary" disabled={busy} onClick={onCreate} type="button">
              新建知识库
            </button>
          </div>
          <ol className="ko-empty-hero__steps" aria-label="知识库使用步骤">
            <li>
              <span className="ko-empty-hero__step-index" aria-hidden="true">
                01
              </span>
              <div>
                <strong>新建知识库</strong>
                <p>为资料建立一个独立入口。</p>
              </div>
            </li>
            <li>
              <span className="ko-empty-hero__step-index" aria-hidden="true">
                02
              </span>
              <div>
                <strong>上传资料</strong>
                <p>支持 Markdown、PDF 和 Office 文档。</p>
              </div>
            </li>
            <li>
              <span className="ko-empty-hero__step-index" aria-hidden="true">
                03
              </span>
              <div>
                <strong>验证后绑定</strong>
                <p>确认检索结果，再绑定到员工或任务。</p>
              </div>
            </li>
          </ol>
        </div>
      )}
    </div>
  );
}

/**
 * Aggregate real KB health from the list payload.
 *
 * Each base carries `documentHealth = {ready, pending, processing, failed}`
 * (filled by `owned_service._document_health_by_kb`). Combined with the
 * visible failed documents, this gives a defensible number to render in
 * the hub side panel.
 *
 * Returns: { score (0-100 int), label (cn), tone: ok|warn|err, hints: [{kind,text}] }
 */
function aggregateBasesHealth(bases) {
  let ready = 0;
  let pending = 0;
  let processing = 0;
  let failed = 0;
  let vectorDegraded = 0;
  let keywordOnlyBases = 0;
  let hidden = 0;
  for (const b of bases || []) {
    if (b && b.hidden) hidden += 1;
    if (b && b.vectorEnabled === false) keywordOnlyBases += 1;
    const h = b && b.documentHealth;
    if (!h) continue;
    ready += Number(h.ready || 0);
    pending += Number(h.pending || 0);
    processing += Number(h.processing || 0);
    failed += Number(h.failed || 0);
    vectorDegraded += Number(h.vectorDegraded || 0);
  }
  const total = ready + pending + processing + failed;
  if (total === 0) {
    return {
      score: 100,
      label: "尚未上传",
      tone: "ok",
      hints: [{ kind: "ok", text: "还没有文档，上传后会显示真实健康度" }],
    };
  }
  // Score = searchable ratio. Vector degrade is a soft warning, not a health crash.
  const readyRatio = ready / total;
  let score = Math.round(readyRatio * 100);
  let label = "健康";
  if (failed > 0) {
    score = Math.max(0, score - Math.min(40, failed * 4));
    label = failed > total / 2 ? "大量失败" : "部分失败";
  }
  if (pending + processing > 0) {
    score = Math.max(0, score - Math.min(20, (pending + processing) * 2));
    if (label === "健康") label = "索引中";
  }
  if (failed === 0 && vectorDegraded > 0 && label === "健康") {
    label = "语义降级";
    score = Math.max(0, score - Math.min(8, Math.ceil(vectorDegraded / 10)));
  }
  const hints = [];
  if (failed > 0) {
    hints.push({
      kind: "err",
      text: `${failed} 篇文档解析失败，查看对应知识库的「索引状态」可重试`,
    });
  } else {
    hints.push({ kind: "ok", text: `没有失败文档（${ready}/${total} 已可检索）` });
  }
  if (pending + processing > 0) {
    hints.push({
      kind: "warn",
      text: `${pending + processing} 篇正在处理，等索引完成会回到 100`,
    });
  } else if (vectorDegraded > 0) {
    hints.push({
      kind: "warn",
      text: `${vectorDegraded} 篇语义检索降级（关键词仍可用；可换模型重建或设为仅关键词）`,
    });
  } else {
    hints.push({ kind: "ok", text: "所有文档已完成解析" });
  }
  if (keywordOnlyBases > 0) {
    hints.push({ kind: "ok", text: `${keywordOnlyBases} 个库为仅关键词模式` });
  } else if (hidden > 0) {
    hints.push({ kind: "warn", text: `另有 ${hidden} 个已停用知识库未计入` });
  }
  const tone = score >= 85 ? "ok" : score >= 60 ? "warn" : "err";
  return { score, label, tone, hints: hints.slice(0, 3) };
}
