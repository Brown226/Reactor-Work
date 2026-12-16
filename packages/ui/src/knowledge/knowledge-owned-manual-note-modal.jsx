import React, { useEffect } from "react";

export function ManualNoteModal({
  title,
  onTitleChange,
  body,
  onBodyChange,
  onSubmit,
  onClose,
  busy,
  heading = "手写 Markdown",
  titleReadOnly = false,
}) {
  // ESC closes; backdrop click closes. Body scroll is locked while open.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div
      aria-modal="true"
      className="ko-manual-modal"
      data-testid="ko-manual-modal"
      onMouseDown={(e) => {
        // Click on the backdrop (not the panel) closes.
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
    >
      <div className="ko-manual-modal__panel">
        <header className="ko-manual-modal__head">
          <h2>{heading}</h2>
          <button
            aria-label="关闭"
            className="ko-manual-modal__close"
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </header>
        <div className="ko-manual-modal__body">
          <input
            autoFocus={!titleReadOnly}
            className="ko-manual-modal__title"
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="标题"
            readOnly={titleReadOnly}
            type="text"
            value={title}
          />
          <textarea
            className="ko-manual-modal__textarea"
            onChange={(e) => onBodyChange(e.target.value)}
            placeholder="正文 Markdown…（⌘/Ctrl+Enter 保存，Esc 取消）"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                if (!busy && String(title || "").trim() && String(body || "").trim()) {
                  onSubmit();
                }
              }
            }}
            rows={18}
            value={body}
          />
        </div>
        <footer className="ko-manual-modal__foot">
          <span className="ko-manual-modal__hint">保存后会自动进入索引</span>
          <div className="ko-manual-modal__actions">
            <button className="ko-btn" onClick={onClose} type="button">
              取消
            </button>
            <button
              className="ko-btn primary"
              disabled={busy || !String(title || "").trim() || !String(body || "").trim()}
              onClick={onSubmit}
              type="button"
            >
              保存并索引
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
