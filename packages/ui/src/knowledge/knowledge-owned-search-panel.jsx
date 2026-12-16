import React, { useCallback, useEffect, useState } from "react";
import { api } from "./kb-api.js";

function HitAssets({ assets }) {
  const list = Array.isArray(assets) ? assets : [];
  const [urls, setUrls] = useState({});
  useEffect(() => {
    let cancelled = false;
    const created = [];
    (async () => {
      const next = {};
      for (const a of list.slice(0, 4)) {
        try {
          const u = await api.fetchOwnedKnowledgeAssetObjectUrl(a.id);
          created.push(u);
          if (!cancelled) next[a.id] = u;
        } catch {
          /* ignore */
        }
      }
      if (!cancelled) setUrls(next);
    })();
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [list.map((a) => a.id).join("|")]);
  if (!list.length) return null;
  return (
    <div className="ko-hit-assets">
      {list.slice(0, 4).map((a) =>
        urls[a.id] ? (
          <img alt={a.alt || "图片"} key={a.id} src={urls[a.id]} title={a.alt || a.id} />
        ) : (
          <span className="ko-badge" key={a.id}>
            {a.alt || "图片"}
          </span>
        ),
      )}
    </div>
  );
}

export function SearchPanel({
  query,
  onQuery,
  onSearch,
  busy,
  hits,
  tagFilter,
  onTagFilter,
  kbTags,
  searchMode,
  onSearchMode,
  onOpenDoc,
  onOpenWikiPage,
  rerankStatus,
  kbId,
  docTitles = [],
  onSearchWith,
}) {
  // 检索历史（2026-12-13）：这一页原来只有输入框，进来不知道搜什么。
  // 用 localStorage 按库存最近 6 条，空态直接给「最近搜过的」和「用文档标题试」。
  const historyKey = `ko.search.history.${kbId || "default"}`;
  const [history, setHistory] = useState([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(historyKey);
      setHistory(raw ? JSON.parse(raw).slice(0, 6) : []);
    } catch {
      setHistory([]);
    }
  }, [historyKey]);

  const remember = useCallback(
    (text) => {
      const value = String(text || "").trim();
      if (!value) return;
      setHistory((prev) => {
        const next = [value, ...prev.filter((item) => item !== value)].slice(0, 6);
        try {
          window.localStorage.setItem(historyKey, JSON.stringify(next));
        } catch {
          /* 隐私模式写不进去就算了 */
        }
        return next;
      });
    },
    [historyKey],
  );

  useEffect(() => {
    if (!busy && hits?.length) remember(query);
  }, [busy, hits, query, remember]);

  const runQuery = (text) => {
    const value = String(text || "").trim();
    if (!value) return;
    onQuery(value);
    if (onSearchWith) onSearchWith(value);
    else onSearch();
  };

  const suggestions = [
    ...history.map((item) => ({ key: `h:${item}`, label: item, kind: "最近" })),
    ...docTitles
      .filter((title) => title && !history.includes(title))
      .slice(0, 3)
      .map((title) => ({ key: `d:${title}`, label: title, kind: "试试" })),
  ].slice(0, 8);

  return (
    <div className="ko-search" data-testid="ko-search-panel">
      <div className="ko-search__bar">
        <div className="ko-search__modes" role="group" aria-label="检索模式">
          {[
            { id: "hybrid", label: "混合" },
            { id: "keyword", label: "关键词" },
            { id: "semantic", label: "语义" },
          ].map((m) => (
            <button
              className={`ko-search__mode${searchMode === m.id ? " is-active" : ""}`}
              key={m.id}
              onClick={() => onSearchMode(m.id)}
              type="button"
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="ko-search__input-row">
          <input
            autoFocus
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSearch();
            }}
            placeholder="检索知识库分块…"
            type="search"
            value={query}
          />
          <button
            className="ko-btn primary"
            disabled={busy || !String(query || "").trim()}
            onClick={onSearch}
            type="button"
          >
            {busy ? "检索中…" : "检索"}
          </button>
        </div>
        {(kbTags || []).length ? (
          <div className="ko-tags ko-tags--filter">
            {(kbTags || []).slice(0, 20).map((t) => (
              <button
                className={`ko-tag${tagFilter === t.tag ? " is-active" : ""}`}
                key={t.tag}
                onClick={() => onTagFilter?.(tagFilter === t.tag ? "" : t.tag)}
                type="button"
              >
                #{t.tag}
                <span className="ko-meta"> {t.count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="ko-search__results" data-testid="ko-search-hits">
        {!hits?.length ? (
          <div className="ko-search__empty">
            <p className="ko-search__empty-title">
              {busy ? "正在检索…" : query.trim() ? "没有匹配结果" : "检索知识库"}
            </p>
            <p className="ko-search__empty-desc">
              {busy
                ? "正在按当前模式检索分块，稍等片刻。"
                : query.trim()
                  ? "换个关键词，或切换混合 / 关键词 / 语义模式。"
                  : "混合检索同时使用关键词与向量，命中后点卡片打开原文。"}
            </p>
            {!query.trim() && suggestions.length ? (
              <div className="ko-search__suggest">
                {suggestions.map((item) => (
                  <button
                    className="ko-search__suggest-chip"
                    key={item.key}
                    onClick={() => runQuery(item.label)}
                    type="button"
                  >
                    <span className="ko-search__suggest-kind">{item.kind}</span>
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            {query.trim() && history.length ? (
              <div className="ko-search__suggest">
                {history.slice(0, 4).map((item) => (
                  <button
                    className="ko-search__suggest-chip"
                    key={`r:${item}`}
                    onClick={() => runQuery(item)}
                    type="button"
                  >
                    <span className="ko-search__suggest-kind">最近</span>
                    {item}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="ko-search__count">
              <span>{hits.length} 条结果</span>
              {rerankStatus ? (
                <span
                  className={`ko-search__rerank${rerankStatus.applied ? " is-applied" : " is-fallback"}`}
                  title={
                    rerankStatus.applied
                      ? `已用重排序模型对 ${rerankStatus.candidates} 条候选精排`
                      : rerankStatus.error === "no_rerank_model"
                        ? "未配置重排序模型，当前按关键词相关度排序"
                        : rerankStatus.error === "mode_not_reranked"
                          ? "当前检索模式不做重排序"
                          : `重排序失败（${rerankStatus.error || "未知原因"}），已回退词面排序`
                  }
                >
                  {rerankStatus.applied ? "已重排" : "未重排"}
                </span>
              ) : null}
            </div>
            <div className="ko-search__list">
              {hits.map((h, index) => (
                <article className="ko-search__hit" key={h.chunkId}>
                  <button
                    className="ko-search__hit-head"
                    onClick={() =>
                      h.wikiPageId
                        ? onOpenWikiPage?.(h.wikiSlug || "")
                        : onOpenDoc?.(h.docId)
                    }
                    type="button"
                  >
                    <span className="ko-search__hit-rank" aria-hidden="true">
                      {index + 1}
                    </span>
                    <strong>{h.title || h.fileName || "文档"}</strong>
                    <span className={`ko-search__hit-kind${h.wikiPageId ? " is-wiki" : ""}`}>
                      {h.wikiPageId ? "知识页" : h.chunkKind || "text"}
                    </span>
                  </button>
                  {h.tags?.length ? (
                    <div className="ko-search__hit-tags">
                      {h.tags.slice(0, 6).map((t) => (
                        <span className="ko-search__hit-tag" key={t}>
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <p className="ko-search__hit-body">{h.content}</p>
                  <HitAssets assets={h.assets} />
                  <button
                    className="ko-link ko-search__hit-open"
                    onClick={() =>
                      h.wikiPageId
                        ? onOpenWikiPage?.(h.wikiSlug || "")
                        : onOpenDoc?.(h.docId)
                    }
                    type="button"
                  >
                    {h.wikiPageId ? "打开知识页" : "打开原文"}
                  </button>
                </article>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
