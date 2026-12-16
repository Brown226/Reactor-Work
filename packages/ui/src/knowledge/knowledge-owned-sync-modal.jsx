import React from "react";
import { formatSyncBytes } from "./knowledge-owned-helpers.js";

export function SyncPreviewModal({
  open,
  loading,
  plan,
  path,
  mode,
  pruneMissing,
  onPruneChange,
  busy,
  error,
  onClose,
  onConfirm,
  onRetry,
}) {
  if (!open) return null;
  const createTotal = Number(plan?.createTotal || 0);
  const updateTotal = Number(plan?.updateTotal || 0);
  const pruneTotal = Number(plan?.pruneTotal || 0);
  const unchanged = Number(plan?.unchanged || 0);
  const skipped = Number(plan?.skipped || 0);
  const hasChanges = Boolean(plan?.hasChanges);
  const title = mode === "import" ? "核对导入清单" : "核对同步清单";
  const confirmLabel = mode === "import" ? "确认导入" : "确认同步";
  const canClose = !busy && !loading;

  const Section = ({ kind, label, total, items }) => {
    if (!total) return null;
    const sample = Array.isArray(items) ? items : [];
    const more = Math.max(0, total - sample.length);
    return (
      <section className={`ko-sync-preview__section is-${kind}`}>
        <header>
          <strong>{label}</strong>
          <span>{total}</span>
        </header>
        <ul>
          {sample.map((item) => (
            <li key={`${kind}:${item.relPath || item.fileName}`}>
              <code title={item.relPath}>{item.relPath || item.fileName}</code>
              {item.sizeBytes != null ? (
                <span className="ko-sync-preview__size">{formatSyncBytes(item.sizeBytes)}</span>
              ) : null}
            </li>
          ))}
        </ul>
        {more > 0 ? <p className="ko-sync-preview__more">…还有 {more} 项未列出</p> : null}
      </section>
    );
  };

  return (
    <div
      className="ko-modal-backdrop"
      onMouseDown={(e) => {
        // Only the dimmed backdrop closes; ignore dialog clicks and opening click-through.
        if (e.target !== e.currentTarget || !canClose) return;
        onClose?.();
      }}
      role="presentation"
    >
      <div
        className="ko-modal ko-sync-preview"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ko-sync-preview-title"
      >
        <h2 id="ko-sync-preview-title">{title}</h2>
        <p className="ko-modal__hint ko-sync-preview__path" title={path || plan?.sourcePath || ""}>
          源目录：{path || plan?.sourcePath || "—"}
        </p>
        {loading ? (
          <p className="ko-modal__hint">正在扫描本地文件夹与知识库差异…</p>
        ) : error ? (
          <div className="ko-sync-preview__error">
            <p className="ko-modal__hint is-warn">{error}</p>
            <button className="ko-btn" disabled={busy} onClick={onRetry} type="button">
              重试扫描
            </button>
          </div>
        ) : plan ? (
          <>
            <div className="ko-sync-preview__stats" aria-label="同步差异摘要">
              <div>
                <strong>{createTotal}</strong>
                <span>新增</span>
              </div>
              <div>
                <strong>{updateTotal}</strong>
                <span>更新</span>
              </div>
              <div>
                <strong>{unchanged}</strong>
                <span>未变</span>
              </div>
              <div>
                <strong>{pruneTotal}</strong>
                <span>将清理</span>
              </div>
              <div>
                <strong>{skipped}</strong>
                <span>已跳过</span>
              </div>
            </div>
            {!hasChanges ? (
              <p className="ko-modal__hint">没有需要同步的变更。仍可确认以刷新记住的源路径。</p>
            ) : null}
            <div className="ko-sync-preview__lists">
              <Section kind="create" label="将新增" total={createTotal} items={plan.create} />
              <Section kind="update" label="将更新" total={updateTotal} items={plan.update} />
              <Section
                kind="prune"
                label="源中已删除（可选清理）"
                total={pruneTotal}
                items={plan.prune}
              />
            </div>
            <label className="ko-modal__toggle">
              <input
                checked={Boolean(pruneMissing)}
                disabled={busy || pruneTotal === 0}
                onChange={(e) => onPruneChange?.(e.target.checked)}
                type="checkbox"
              />
              <span>
                同步后清理知识库中源目录已不存在的文档{pruneTotal ? `（${pruneTotal}）` : ""}
              </span>
            </label>
          </>
        ) : (
          <p className="ko-modal__hint is-warn">未能生成同步清单</p>
        )}
        <div className="ko-modal__actions">
          <button className="ko-btn" disabled={!canClose} onClick={onClose} type="button">
            取消
          </button>
          <button
            className="ko-btn primary"
            disabled={busy || loading || !plan || Boolean(error)}
            onClick={onConfirm}
            type="button"
          >
            {busy ? "同步中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
