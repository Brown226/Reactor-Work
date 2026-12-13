"""把 Wiki 页面物化成可检索的索引行（Phase 1）。

## 为什么这么做

检索链路（`retrieve.search_keyword` / `search_vector` / `enrich_hits`）全部以
`kb_chunks` 为中心，并且要求 chunk 挂在一个 `parse_status='completed'` 的
`kb_documents` 行上。Wiki 页面原来只活在 `wiki_pages` 表里，所以问答和检索
完全看不到它们 —— 用户明明在 Wiki 页签里看到整理好的条目，提问时却只召回
原始文档碎片。

这里给每个 Wiki 页面生成一篇**合成文档**（`source_type='wiki'`）+ 若干 chunk：

- 检索、引用、问答上下文全部复用现有链路，`retrieve.py` 不需要新增分支；
- 合成文档不出现在文档树、不参与文档计数（`list_documents` / 健康度查询已过滤
  `source_type='wiki'`），对用户来说仍然是"一篇 Wiki 页"；
- 关闭 Wiki 或删库时按 `source_type='wiki'` 整体清理即可回滚。

## 写入策略

- 正文用 `wiki_chunker.auto_chunk_document` 按标题切段（Markdown 语义分块），
  单页过长也不会超出 embedding 窗口；
- chunk 先以 `enabled=1` + FTS 落库，向量化由 `embed_pending()` 异步补，
  即使没有 embedding 模型，关键词检索也能命中（与文档索引的降级策略一致）；
- 每个页面对应固定 doc id（`wikidoc_<page_id>`），重建时整篇替换，天然幂等。
"""

from __future__ import annotations

import logging
from typing import Any, Mapping

from knowledge_sidecar.owned.ids import new_id, utc_now
from knowledge_sidecar.owned.kb_conn import db_for_kb
from knowledge_sidecar.owned import vector_index
from knowledge_sidecar.owned.retrieve import WIKI_DOC_PREFIX, index_fts, pack_embedding

logger = logging.getLogger(__name__)

WIKI_SOURCE_TYPE = "wiki"
WIKI_CHUNK_KIND = "wiki_page"

_EMBED_BATCH = 32
_EMBED_LIMIT = 400


def wiki_doc_id(page_id: str) -> str:
    return f"{WIKI_DOC_PREFIX}{page_id}"


def is_wiki_doc_id(doc_id: str | None) -> bool:
    return str(doc_id or "").startswith(WIKI_DOC_PREFIX)


def _field(page: Mapping[str, Any] | Any, *names: str, default: Any = "") -> Any:
    """Read a page field from either a camelCase dict or a sqlite3.Row."""
    for name in names:
        try:
            value = page[name]
        except (KeyError, IndexError, TypeError):
            continue
        if value is not None:
            return value
    return default


def _page_payload(page: Mapping[str, Any] | Any) -> dict[str, Any]:
    return {
        "id": str(_field(page, "id")),
        "slug": str(_field(page, "slug")),
        "title": str(_field(page, "title")),
        "pageType": str(_field(page, "pageType", "page_type")),
        "summary": str(_field(page, "summary")),
        "bodyMd": str(_field(page, "bodyMd", "body_md")),
        "aliases": _field(page, "aliases", "aliases_json", default=[]),
    }


def _chunk_pieces(title: str, slug: str, body: str) -> list[dict[str, str]]:
    """Split a page into markdown sections; always returns at least one piece."""
    from knowledge_sidecar.wiki_chunker import auto_chunk_document

    text = (body or "").strip() or title
    try:
        pieces = auto_chunk_document(text, file_name=f"{slug or 'wiki'}.md")
    except Exception:
        logger.debug("wiki chunk split failed slug=%s", slug, exc_info=True)
        pieces = []
    out: list[dict[str, str]] = []
    for piece in pieces:
        content = str(piece.get("content") or "").strip()
        if not content:
            continue
        heading = str(piece.get("heading_path") or "").strip()
        out.append(
            {
                "content": content,
                "heading_path": heading,
                "context_header": f"{title} · {heading}" if heading and heading not in title else title,
                "tokens": str(int(piece.get("token_count") or 0)),
            }
        )
    if not out:
        out.append({"content": text, "heading_path": "", "context_header": title, "tokens": "0"})
    return out


def _delete_doc_rows(conn: Any, doc_id: str) -> None:
    ids = [str(r["id"]) for r in conn.execute("SELECT id FROM kb_chunks WHERE doc_id=?", (doc_id,)).fetchall()]
    if ids:
        try:
            vector_index.delete_chunk_ids(conn, ids)
        except Exception:
            logger.debug("wiki vec cleanup skipped doc=%s", doc_id, exc_info=True)
        placeholders = ",".join("?" * len(ids))
        conn.execute(f"DELETE FROM kb_chunk_embeddings WHERE chunk_id IN ({placeholders})", ids)
        conn.execute(f"DELETE FROM kb_chunks_fts WHERE chunk_id IN ({placeholders})", ids)
    conn.execute("DELETE FROM kb_chunks WHERE doc_id=?", (doc_id,))
    conn.execute("DELETE FROM kb_documents WHERE id=?", (doc_id,))


def index_page_in_db(conn: Any, *, kb_id: str, page: Mapping[str, Any] | Any) -> list[str]:
    """Upsert one synthetic wiki document + chunks. Returns the chunk ids."""
    payload = _page_payload(page)
    page_id = payload["id"]
    if not page_id:
        raise ValueError("wiki page id required")
    doc_id = wiki_doc_id(page_id)
    now = utc_now()
    pieces = _chunk_pieces(payload["title"], payload["slug"], payload["bodyMd"])

    _delete_doc_rows(conn, doc_id)
    conn.execute(
        """
        INSERT INTO kb_documents(
          id, kb_id, title, source_type, file_name, mime, size_bytes, content_hash,
          blob_path, folder_path, sort_order, parse_status, index_status,
          keyword_status, vector_status, index_error, error_message, chunk_count,
          summary_status, summary_text, tags_json, frontmatter_json, source_rel_path,
          latest_job_id, created_at, updated_at, deleted_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
          title=excluded.title, source_type=excluded.source_type,
          file_name=excluded.file_name, mime=excluded.mime,
          size_bytes=excluded.size_bytes, parse_status='completed',
          index_status='ready', keyword_status='ready',
          vector_status='pending', index_error='', error_message='',
          chunk_count=excluded.chunk_count, summary_text=excluded.summary_text,
          updated_at=excluded.updated_at, deleted_at=NULL
        """,
        (
            doc_id,
            kb_id,
            payload["title"] or payload["slug"] or page_id,
            WIKI_SOURCE_TYPE,
            f"{payload['slug'] or page_id}.md",
            "text/markdown",
            len(payload["bodyMd"].encode("utf-8")),
            "",
            "",
            "",
            0,
            "completed",
            "ready",
            "ready",
            "pending",
            "",
            "",
            len(pieces),
            "none",
            payload["summary"],
            "[]",
            "{}",
            "",
            None,
            now,
            now,
            None,
        ),
    )

    chunk_ids: list[str] = []
    for ordinal, piece in enumerate(pieces):
        cid = new_id("wchk_")
        chunk_ids.append(cid)
        conn.execute(
            """
            INSERT INTO kb_chunks(
              id, kb_id, doc_id, ordinal, content, context_header, token_estimate,
              heading_path, chunk_kind, enabled, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                cid,
                kb_id,
                doc_id,
                ordinal,
                piece["content"],
                piece["context_header"],
                int(piece["tokens"] or 0),
                piece["heading_path"],
                WIKI_CHUNK_KIND,
                1,
                now,
                now,
            ),
        )
        fts_text = f"{piece['context_header']}\n{piece['content']}".strip()
        index_fts(conn, chunk_id=cid, kb_id=kb_id, doc_id=doc_id, content=fts_text)
    return chunk_ids


def index_page(kb_id: str, page: Mapping[str, Any] | Any) -> list[str]:
    """Index one page into its own index DB (best-effort; never raises to callers)."""
    try:
        with db_for_kb(kb_id) as conn:
            return index_page_in_db(conn, kb_id=kb_id, page=page)
    except Exception:
        logger.warning("wiki page index failed kb=%s page=%s", kb_id, _field(page, "id"), exc_info=True)
        return []


def is_indexed(kb_id: str) -> bool:
    """Whether this KB already has at least one wiki synthetic document."""
    try:
        with db_for_kb(kb_id) as conn:
            row = conn.execute(
                "SELECT 1 FROM kb_documents WHERE kb_id=? AND source_type=? LIMIT 1",
                (kb_id, WIKI_SOURCE_TYPE),
            ).fetchone()
        return row is not None
    except Exception:
        # 查不到就当已索引，避免每次打开 Wiki 页都重跑一遍重建。
        return True


def delete_page(kb_id: str, page_id: str) -> None:
    try:
        with db_for_kb(kb_id) as conn:
            _delete_doc_rows(conn, wiki_doc_id(page_id))
    except Exception:
        logger.debug("wiki page index delete failed kb=%s page=%s", kb_id, page_id, exc_info=True)


def reindex_kb(kb_id: str) -> int:
    """Rebuild every page's index and drop stale wiki docs. Returns page count."""
    count = 0
    try:
        with db_for_kb(kb_id) as conn:
            rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, slug, title, page_type, body_md, summary FROM wiki_pages "
                    "WHERE kb_id=? AND deleted_at IS NULL",
                    (kb_id,),
                ).fetchall()
            ]
            live = {str(r["id"]) for r in rows}
            stale = conn.execute(
                "SELECT id FROM kb_documents WHERE kb_id=? AND source_type=?",
                (kb_id, WIKI_SOURCE_TYPE),
            ).fetchall()
            for row in stale:
                doc_id = str(row["id"])
                if doc_id.startswith(WIKI_DOC_PREFIX) and doc_id[len(WIKI_DOC_PREFIX):] not in live:
                    _delete_doc_rows(conn, doc_id)
            for row in rows:
                index_page_in_db(conn, kb_id=kb_id, page=row)
                count += 1
    except Exception:
        logger.warning("wiki reindex failed kb=%s", kb_id, exc_info=True)
        return count
    return count


async def embed_pending(kb_id: str, *, limit: int = _EMBED_LIMIT) -> int:
    """Vectorise wiki chunks that were only keyword-indexed. Best-effort."""
    try:
        with db_for_kb(kb_id) as conn:
            rows = conn.execute(
                """
                SELECT c.id, c.doc_id, c.content, c.context_header
                FROM kb_chunks c
                LEFT JOIN kb_chunk_embeddings e ON e.chunk_id = c.id
                WHERE c.kb_id=? AND c.chunk_kind=? AND c.enabled=1 AND e.chunk_id IS NULL
                ORDER BY c.doc_id, c.ordinal
                LIMIT ?
                """,
                (kb_id, WIKI_CHUNK_KIND, int(limit)),
            ).fetchall()
        if not rows:
            return 0
    except Exception:
        logger.debug("wiki embed scan failed kb=%s", kb_id, exc_info=True)
        return 0

    from knowledge_sidecar.embedding import get_embeddings
    from knowledge_sidecar.owned.db import db
    from knowledge_sidecar.owned.pipeline import _model_config_for_base

    with db() as conn:
        base = conn.execute("SELECT * FROM kb_bases WHERE id=?", (kb_id,)).fetchone()
    base_d = dict(base or {})
    if not base_d or not str(base_d.get("embedding_model") or "").strip():
        # 没绑 embedding 模型的库只做关键词检索，和文档索引的降级策略一致。
        return 0
    mc = _model_config_for_base(base_d)
    model_name = str(base_d.get("embedding_model") or "")

    chunk_ids = [str(r["id"]) for r in rows]
    doc_by_chunk = {str(r["id"]): str(r["doc_id"]) for r in rows}
    inputs = []
    for r in rows:
        header = str(r["context_header"] or "").strip()
        body = str(r["content"] or "")
        inputs.append(f"{header}\n{body}".strip() if header else body)

    vectors: list[list[float]] = []
    try:
        for start in range(0, len(inputs), _EMBED_BATCH):
            batch = inputs[start : start + _EMBED_BATCH]
            part = await get_embeddings(batch, mc, batch_size=len(batch), purpose="index", kb_id=kb_id)
            vectors.extend(part)
    except Exception as exc:  # noqa: BLE001 — 向量化失败只影响语义召回
        logger.warning("wiki embed skipped kb=%s: %s", kb_id, exc)
        return 0
    if len(vectors) != len(chunk_ids):
        logger.warning("wiki embed size mismatch kb=%s %s/%s", kb_id, len(vectors), len(chunk_ids))
        return 0

    dim = len(vectors[0])
    now = utc_now()
    try:
        with db_for_kb(kb_id) as conn:
            vector_index.insert_many(
                conn,
                kb_id=kb_id,
                dim=dim,
                model=model_name,
                rows=[(cid, list(vec)) for cid, vec in zip(chunk_ids, vectors)],
            )
            for cid, vec in zip(chunk_ids, vectors):
                conn.execute(
                    """
                    INSERT OR REPLACE INTO kb_chunk_embeddings(
                      chunk_id, kb_id, doc_id, dim, embedding, model, created_at
                    ) VALUES (?,?,?,?,?,?,?)
                    """,
                    (cid, kb_id, doc_by_chunk.get(cid, ""), dim, pack_embedding(list(vec)), model_name, now),
                )
            conn.execute(
                "UPDATE kb_documents SET vector_status='ready', updated_at=? "
                "WHERE kb_id=? AND source_type=?",
                (now, kb_id, WIKI_SOURCE_TYPE),
            )
    except Exception:
        # 向量写失败不影响关键词召回，下次 finalize 会重试。
        logger.warning("wiki embed persist failed kb=%s", kb_id, exc_info=True)
        return 0
    return len(chunk_ids)
