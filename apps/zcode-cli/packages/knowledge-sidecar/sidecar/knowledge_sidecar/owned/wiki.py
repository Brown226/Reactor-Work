"""Wiki pages + G1 link graph (Phase B)."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from knowledge_sidecar.owned.ids import new_id, utc_now
from knowledge_sidecar.owned.kb_conn import db_for_kb

logger = logging.getLogger(__name__)

_WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]")
_MD_WIKI_LINK_RE = re.compile(r"\[([^\]]+)\]\(wiki:([^)\s]+)\)")


def _loads(raw: str | None, default: Any) -> Any:
    try:
        return json.loads(raw or "") if raw else default
    except Exception:
        return default


def _row_page(row: Any) -> dict[str, Any]:
    d = dict(row)
    return {
        "id": d["id"],
        "kbId": d["kb_id"],
        "slug": d["slug"],
        "title": d["title"],
        "pageType": d["page_type"],
        "status": d["status"],
        "folderId": d.get("folder_id") or "",
        "bodyMd": d.get("body_md") or "",
        "summary": d.get("summary") or "",
        "aliases": _loads(d.get("aliases_json"), []),
        "sourceRefs": _loads(d.get("source_refs_json"), []),
        "chunkRefs": _loads(d.get("chunk_refs_json"), []),
        "inLinks": _loads(d.get("in_links_json"), []),
        "outLinks": _loads(d.get("out_links_json"), []),
        "version": d.get("version") or 1,
        "lastEditSource": d.get("last_edit_source") or "",
        "createdAt": d.get("created_at"),
        "updatedAt": d.get("updated_at"),
    }


def list_pages(
    kb_id: str, *, page_type: str | None = None, ensure_index: bool = True
) -> list[dict[str, Any]]:
    with db_for_kb(kb_id) as conn:
        if page_type:
            rows = conn.execute(
                """
                SELECT * FROM wiki_pages
                WHERE kb_id=? AND deleted_at IS NULL AND page_type=?
                ORDER BY title ASC
                """,
                (kb_id, page_type),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM wiki_pages
                WHERE kb_id=? AND deleted_at IS NULL
                ORDER BY page_type ASC, title ASC
                """,
                (kb_id,),
            ).fetchall()
    pages = [_row_page(r) for r in rows]
    if pages and ensure_index:
        # 老库自愈：Wiki 页早于检索索引上线时只有 wiki_pages、没有合成文档，
        # 打开 Wiki 页签即补建一次（之后 is_indexed 直接返回 True，不会重复）。
        try:
            from knowledge_sidecar.owned import wiki_index

            if not wiki_index.is_indexed(kb_id):
                wiki_index.reindex_kb(kb_id)
        except Exception:
            logger.debug("wiki lazy index skipped kb=%s", kb_id, exc_info=True)
    return pages


def get_page(kb_id: str, slug: str) -> dict[str, Any] | None:
    with db_for_kb(kb_id) as conn:
        row = conn.execute(
            """
            SELECT * FROM wiki_pages
            WHERE kb_id=? AND slug=? AND deleted_at IS NULL
            """,
            (kb_id, slug),
        ).fetchone()
    return _row_page(row) if row else None


def get_page_by_id(page_id: str) -> dict[str, Any] | None:
    kid = _kb_id_for_wiki_page(page_id)
    if not kid:
        return None
    with db_for_kb(kid) as conn:
        row = conn.execute(
            "SELECT * FROM wiki_pages WHERE id=? AND deleted_at IS NULL",
            (page_id,),
        ).fetchone()
    return _row_page(row) if row else None


def _kb_id_for_wiki_page(page_id: str) -> str | None:
    """Wiki pages live in per-KB index DBs; resolve the owning KB first."""
    pid = str(page_id or "").strip()
    if not pid:
        return None
    try:
        from knowledge_sidecar.owned.service import list_bases

        for b in list_bases():
            kid = str(b.get("id") or "").strip()
            if not kid:
                continue
            try:
                with db_for_kb(kid) as conn:
                    row = conn.execute("SELECT 1 FROM wiki_pages WHERE id=?", (pid,)).fetchone()
                if row:
                    return kid
            except Exception:
                continue
    except Exception:
        logger.debug("wiki page kb lookup failed for %s", pid, exc_info=True)
    return None


def extract_out_links(body_md: str) -> list[str]:
    slugs: list[str] = []
    seen: set[str] = set()
    for rx in (_WIKILINK_RE, _MD_WIKI_LINK_RE):
        for m in rx.finditer(body_md or ""):
            slug = (m.group(1) if rx is _WIKILINK_RE else m.group(2)).strip()
            slug = slug.replace("\\", "/").strip("/")
            if not slug or slug in seen:
                continue
            seen.add(slug)
            slugs.append(slug)
    return slugs


# ---------------------------------------------------------------------------
# 概念页跨文档聚合（2026-12-13，M2）
#
# 旧管线每篇文档各写各的 `concept/<标题>`：两篇讲同一个概念时后写的直接把
# 前一篇覆盖掉，`source_refs` 也只剩最后一个来源。这里把概念页做成「一页
# 多来源」：每个来源文档追加一个小节，正文用注释标记去重，来源与 chunk 引用
# 取并集；标题先做序号/标点归一，避免「一、变压器」和「变压器」变成两页。
# ---------------------------------------------------------------------------

_CONCEPT_PREFIX_RE = re.compile(
    r"^\s*(?:第[一二三四五六七八九十百零0-9]+[章节部分篇讲]"
    r"|[0-9]+(?:\.[0-9]+)+(?=\s|[\u4e00-\u9fff])"
    r"|[0-9]+\s*[、.．)）]"
    r"|[（(]\s*[一二三四五六七八九十0-9]+\s*[)）]"
    r"|[一二三四五六七八九十]+\s*[、.．])"
)
_TITLE_TRIM = "：:。.,，;；、-_—~·()（）[]【】《》\"'“”‘’?？!！ "


def normalize_concept_title(title: str) -> str:
    """归一化概念标题：剥序号、去空白、去首尾标点。"""
    original = str(title or "").strip()
    text = original
    prev = None
    while prev != text:
        prev = text
        text = _CONCEPT_PREFIX_RE.sub("", text).strip()
    text = re.sub(r"[\s\u3000]+", "", text)
    text = text.strip(_TITLE_TRIM)
    return text or original


def slugify_concept(title: str) -> str:
    raw = re.sub(r"\s+", "-", (title or "").strip().lower())
    raw = re.sub(r"[^\w\u4e00-\u9fff\-]+", "", raw, flags=re.UNICODE)
    return (raw or "untitled")[:80]


def concept_slug(title: str) -> str:
    return f"concept/{slugify_concept(normalize_concept_title(title))}"


def _source_marker(doc_id: str) -> str:
    return f"<!-- src:{doc_id} -->"


# 概念页正文上限（2026-12-13）。每个来源都会追加一节，热门概念能被几十篇文档
# 追加到几万字，然后被切成几十个 wiki_chunk —— 同一页在检索里被摊薄成很多
# 小碎片，反而排不过普通文档。超限时保留最新的来源，老的折叠成一句提示。
MAX_CONCEPT_BODY_CHARS = 12000


def _trim_concept_body(body: str, limit: int = MAX_CONCEPT_BODY_CHARS) -> str:
    if len(body) <= limit:
        return body
    idx = body.find("\n## 来自《")
    if idx < 0:
        return body[:limit]
    head = body[:idx].strip()
    blocks = [b.strip() for b in re.split(r"(?=\n## 来自《)", body[idx:]) if b.strip()]
    kept: list[str] = []
    total = len(head) + 60  # 给折叠提示预留空间
    for block in reversed(blocks):
        if total + len(block) > limit:
            break
        kept.insert(0, block)
        total += len(block) + 2
    omitted = len(blocks) - len(kept)
    note = (
        f"\n\n> 更早的 {omitted} 个来源小节因篇幅上限已折叠，可在「来源」里按文档查回。"
        if omitted
        else ""
    )
    return "\n\n".join(part for part in [head, *kept, note.strip()] if part)


def merge_concept_from_doc(
    *,
    kb_id: str,
    title: str,
    doc_id: str,
    doc_title: str,
    snippet: str,
    summary: str = "",
    chunk_ids: list[str] | None = None,
    index: bool = False,
) -> dict[str, Any]:
    """把「某个文档里的某个概念」并进概念页；同一文档重复写不会叠加小节。"""
    key = normalize_concept_title(title)
    slug = concept_slug(key)
    source_ref = f"{doc_id}|{doc_title}"
    marker = _source_marker(doc_id)
    text = (snippet or "").strip() or key
    section = (
        f"## 来自《{doc_title}》\n\n"
        f"{text}\n\n"
        f"> 来源：[[summary/{doc_id}|{doc_title}]]\n\n"
        f"{marker}"
    )

    existing = get_page(kb_id, slug)
    if existing:
        body = str(existing.get("bodyMd") or "")
        if marker in body:
            return existing
        body = _trim_concept_body(body.rstrip() + "\n\n" + section + "\n")
        refs = list(existing.get("sourceRefs") or [])
        if source_ref not in refs:
            refs.append(source_ref)
        chunks = list(existing.get("chunkRefs") or [])
        for cid in chunk_ids or []:
            if cid not in chunks:
                chunks.append(cid)
        return upsert_page(
            kb_id=kb_id,
            slug=slug,
            title=str(existing.get("title") or key),
            page_type="concept",
            body_md=body,
            summary=str(existing.get("summary") or summary),
            source_refs=refs[:50],
            chunk_refs=chunks[:200],
            edit_source="pipeline",
            index=index,
        )

    body = "\n".join(
        [
            f"# {key}",
            "",
            section,
            "",
            "- 返回 [[index|知识库索引]]",
            "",
        ]
    )
    aliases = [str(title).strip()] if str(title).strip() and str(title).strip() != key else None
    return upsert_page(
        kb_id=kb_id,
        slug=slug,
        title=key,
        page_type="concept",
        body_md=body,
        summary=(summary or text)[:200],
        source_refs=[source_ref],
        chunk_refs=list(chunk_ids or []),
        aliases=aliases,
        edit_source="pipeline",
        index=index,
    )


def _soft_delete_page(kb_id: str, page_id: str) -> None:
    now = utc_now()
    with db_for_kb(kb_id) as conn:
        conn.execute(
            "UPDATE wiki_pages SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at IS NULL",
            (now, now, page_id),
        )


def delete_page(kb_id: str, page_id: str) -> None:
    """软删页面，并同步移除它的合成检索文档。"""
    _soft_delete_page(kb_id, page_id)
    try:
        from knowledge_sidecar.owned import wiki_index

        wiki_index.delete_page(kb_id, page_id)
    except Exception:
        logger.debug("wiki index delete skipped page=%s", page_id, exc_info=True)


def _drop_source_section(body: str, marker: str) -> str:
    """删掉某个来源小节（从「## 来自《…》」到该来源的结束标记）。"""
    idx = body.find(marker)
    if idx < 0:
        return body
    start = body.rfind("\n## 来自《", 0, idx)
    # marker 之前还有更近的来源标题 → 说明它不属于那个小节，只删标记本身。
    if start < 0 or body.find("\n## 来自《", start + 1, idx) != -1:
        return (body[:idx] + body[idx + len(marker) :]).strip()
    end = idx + len(marker)
    return (body[:start].rstrip() + "\n\n" + body[end:].lstrip("\n")).strip()


def _rebuild_concept_without(body: str, marker: str) -> tuple[str, int]:
    """概念页去掉某个来源后，用剩下的小节重排正文。

    概念页的第一段是「首个来源的摘要」，它和 `## 来自《…》` 小节内容重复；
    纯文本裁剪会留下这段摘要，所以这里按小节重建，只保留标题行。
    """
    idx = body.find("\n## 来自《")
    head = body[:idx] if idx >= 0 else body
    title_line = next(
        (line for line in head.splitlines() if line.strip().startswith("#")),
        "# 概念",
    )
    blocks = re.split(r"(?=\n## 来自《)", body[idx:]) if idx >= 0 else []
    kept = [block.strip() for block in blocks if marker not in block and block.strip()]
    parts = [title_line.strip(), *kept, "- 返回 [[index|知识库索引]]"]
    return "\n\n".join(part for part in parts if part), len(kept)


def purge_source_doc(kb_id: str, doc_id: str) -> dict[str, int]:
    """文档删除后的 Wiki 级联（2026-12-13）。

    - `summary/<doc_id>`：整页软删 + 删合成检索文档；
    - 其它页（概念页）：只摘掉这个文档的来源小节与 sourceRefs；
      摘完没有任何来源了就整页删掉。
    """
    marker = _source_marker(doc_id)
    summary_slug = f"summary/{doc_id}"
    with db_for_kb(kb_id) as conn:
        rows = conn.execute(
            """
            SELECT id, slug, title, page_type, body_md, summary, source_refs_json, chunk_refs_json
            FROM wiki_pages
            WHERE kb_id=? AND deleted_at IS NULL AND (slug=? OR body_md LIKE ?)
            """,
            (kb_id, summary_slug, f"%{marker}%"),
        ).fetchall()
    removed = edited = 0
    for row in rows:
        page_id = str(row["id"])
        slug = str(row["slug"] or "")
        if slug == summary_slug:
            delete_page(kb_id, page_id)
            removed += 1
            continue
        body = _drop_source_section(str(row["body_md"] or ""), marker)
        refs = [
            ref
            for ref in _loads(row["source_refs_json"], [])
            if not str(ref).startswith(f"{doc_id}|")
        ]
        page_type = str(row["page_type"] or "concept")
        if page_type == "concept":
            body, kept = _rebuild_concept_without(
                str(row["body_md"] or ""), marker
            )
            if not kept or not refs:
                delete_page(kb_id, page_id)
                removed += 1
                continue
        upsert_page(
            kb_id=kb_id,
            slug=slug,
            title=str(row["title"] or slug),
            page_type=page_type,
            body_md=body,
            summary=str(row["summary"] or ""),
            source_refs=refs,
            chunk_refs=_loads(row["chunk_refs_json"], []),
            edit_source="doc_delete",
            index=True,
        )
        edited += 1
    return {"removed": removed, "edited": edited}


def merge_concept_pages(
    kb_id: str, target_slug: str, source_slugs: list[str]
) -> dict[str, Any]:
    """把若干概念页手工合并进目标页（2026-12-13）。

    自动合并只认「标题归一化后相同」，同义不同名（RAG / 检索增强生成）合不了，
    所以留一个人工入口。
    """
    target = get_page(kb_id, target_slug)
    if not target or str(target.get("pageType")) != "concept":
        raise ValueError("只能合并概念页，且目标页必须存在")
    body = str(target.get("bodyMd") or "")
    refs = list(target.get("sourceRefs") or [])
    chunks = list(target.get("chunkRefs") or [])
    merged = 0
    for slug in source_slugs or []:
        slug = str(slug or "").strip()
        if not slug or slug == target_slug:
            continue
        dup = get_page(kb_id, slug)
        if not dup or str(dup.get("pageType")) != "concept":
            continue
        dup_body = re.sub(
            r"^\s*#\s+.*\n+", "", str(dup.get("bodyMd") or ""), count=1
        ).strip()
        if dup_body:
            body = (
                body.rstrip()
                + f"\n\n### 合并自《{dup.get('title')}》\n\n{dup_body}\n\n"
                + f"<!-- merged:{dup.get('id')} -->\n"
            )
        for ref in dup.get("sourceRefs") or []:
            if ref not in refs:
                refs.append(ref)
        for cid in dup.get("chunkRefs") or []:
            if cid not in chunks:
                chunks.append(cid)
        body = body.replace(f"[[{slug}|", f"[[{target_slug}|")
        delete_page(kb_id, str(dup.get("id")))
        merged += 1
    if merged:
        page = upsert_page(
            kb_id=kb_id,
            slug=target_slug,
            title=str(target.get("title") or target_slug),
            page_type="concept",
            body_md=body,
            summary=str(target.get("summary") or ""),
            source_refs=refs[:50],
            chunk_refs=chunks[:200],
            edit_source="manual",
            index=True,
        )
        return {"page": page, "merged": merged}
    return {"page": target, "merged": 0}


def merge_duplicate_concepts(kb_id: str) -> int:
    """把同一概念的多页（历史数据/不同写法）合成一页，返回合并的页数。"""
    with db_for_kb(kb_id) as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM wiki_pages WHERE kb_id=? AND page_type='concept' AND deleted_at IS NULL",
                (kb_id,),
            ).fetchall()
        ]
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        groups.setdefault(normalize_concept_title(str(row.get("title") or "")), []).append(_row_page(row))

    merged = 0
    for key, group in groups.items():
        if len(group) < 2:
            continue
        group.sort(key=lambda p: (-len(p.get("sourceRefs") or []), str(p.get("createdAt") or "")))
        keeper, dups = group[0], group[1:]
        body = str(keeper.get("bodyMd") or "")
        refs = list(keeper.get("sourceRefs") or [])
        chunks = list(keeper.get("chunkRefs") or [])
        changed = False
        for dup in dups:
            dup_body = re.sub(r"^\s*#\s+.*\n+", "", str(dup.get("bodyMd") or ""), count=1).strip()
            if dup_body:
                body = body.rstrip() + f"\n\n### 合并自《{dup.get('title')}》\n\n{dup_body}\n\n<!-- merged:{dup.get('id')} -->\n"
            for ref in dup.get("sourceRefs") or []:
                if ref not in refs:
                    refs.append(ref)
            for cid in dup.get("chunkRefs") or []:
                if cid not in chunks:
                    chunks.append(cid)
            body = body.replace(f"[[{dup.get('slug')}|", f"[[{keeper.get('slug')}|")
            delete_page(kb_id, str(dup.get("id")))
            merged += 1
            changed = True
        if changed:
            upsert_page(
                kb_id=kb_id,
                slug=str(keeper.get("slug") or concept_slug(key)),
                title=str(keeper.get("title") or key),
                page_type="concept",
                body_md=body,
                summary=str(keeper.get("summary") or ""),
                source_refs=refs[:50],
                chunk_refs=chunks[:200],
                edit_source="pipeline",
                index=False,
            )
    return merged


def upsert_page(
    *,
    kb_id: str,
    slug: str,
    title: str,
    page_type: str,
    body_md: str,
    summary: str = "",
    source_refs: list[str] | None = None,
    chunk_refs: list[str] | None = None,
    aliases: list[str] | None = None,
    edit_source: str = "pipeline",
    editor_id: str = "",
    status: str = "published",
    folder_id: str = "",
    index: bool = True,
) -> dict[str, Any]:
    now = utc_now()
    slug = str(slug or "").strip().replace("\\", "/").strip("/")
    if not slug:
        raise ValueError("slug required")
    out_links = extract_out_links(body_md)
    with db_for_kb(kb_id) as conn:
        existing = conn.execute(
            "SELECT * FROM wiki_pages WHERE kb_id=? AND slug=? AND deleted_at IS NULL",
            (kb_id, slug),
        ).fetchone()
        if existing:
            page_id = existing["id"]
            # 内容没变就不涨版本（2026-12-13）：重建 Wiki 会把同一页反复写，
            # 每次都 +1 的话 50 版上限很快被「重建噪声」占满，真正要找回的那次
            # 人工编辑反而先被 prune 掉。
            unchanged = (
                str(existing["title"]) == str(title)
                and str(existing["body_md"] or "") == str(body_md or "")
                and str(existing["summary"] or "") == str(summary or "")
                and str(existing["page_type"]) == str(page_type)
            )
            version = int(existing["version"] or 1)
            if not unchanged:
                version += 1
                # revision snapshot of previous
                conn.execute(
                    """
                    INSERT OR IGNORE INTO wiki_page_revisions(
                      id, page_id, version, title, body_md, summary, page_type, status,
                      aliases_json, edit_source, editor_id, created_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        new_id("wrev_"),
                        page_id,
                        int(existing["version"] or 1),
                        existing["title"],
                        existing["body_md"],
                        existing["summary"] or "",
                        existing["page_type"],
                        existing["status"],
                        existing["aliases_json"] or "[]",
                        existing["last_edit_source"] or "pipeline",
                        existing["last_editor_id"] or "",
                        now,
                    ),
                )
                _prune_revisions(conn, page_id)
            conn.execute(
                """
                UPDATE wiki_pages SET
                  title=?, page_type=?, status=?, folder_id=?, body_md=?, summary=?,
                  aliases_json=?, source_refs_json=?, chunk_refs_json=?,
                  out_links_json=?, version=?, last_edit_source=?, last_editor_id=?,
                  updated_at=?
                WHERE id=?
                """,
                (
                    title,
                    page_type,
                    status,
                    folder_id,
                    body_md,
                    summary or "",
                    json.dumps(aliases or _loads(existing["aliases_json"], []), ensure_ascii=False),
                    json.dumps(source_refs if source_refs is not None else _loads(existing["source_refs_json"], []), ensure_ascii=False),
                    json.dumps(chunk_refs if chunk_refs is not None else _loads(existing["chunk_refs_json"], []), ensure_ascii=False),
                    json.dumps(out_links, ensure_ascii=False),
                    version,
                    edit_source,
                    editor_id,
                    now,
                    page_id,
                ),
            )
        else:
            page_id = new_id("wpg_")
            conn.execute(
                """
                INSERT INTO wiki_pages(
                  id, kb_id, slug, title, page_type, status, folder_id, body_md, summary,
                  aliases_json, source_refs_json, chunk_refs_json, in_links_json, out_links_json,
                  version, last_edit_source, last_editor_id, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    page_id,
                    kb_id,
                    slug,
                    title,
                    page_type,
                    status,
                    folder_id,
                    body_md,
                    summary or "",
                    json.dumps(aliases or [], ensure_ascii=False),
                    json.dumps(source_refs or [], ensure_ascii=False),
                    json.dumps(chunk_refs or [], ensure_ascii=False),
                    "[]",
                    json.dumps(out_links, ensure_ascii=False),
                    1,
                    edit_source,
                    editor_id,
                    now,
                    now,
                ),
            )
    page = get_page(kb_id, slug)  # type: ignore[assignment]
    # 同步把页面写进检索索引（合成文档 + FTS）。批量生成时由 finalize 统一重建，
    # 见 wiki_pipeline.run_wiki_finalize → wiki_index.reindex_kb。
    if index and page:
        try:
            from knowledge_sidecar.owned import wiki_index

            wiki_index.index_page(kb_id, page)
        except Exception:
            logger.debug("wiki page index skipped slug=%s", slug, exc_info=True)
    return page  # type: ignore[return-value]


# 每个页面保留的历史版本数。批量重建会让同一页反复更新，不设上限库会一直长。
WIKI_REVISION_KEEP = 50


def _prune_revisions(conn: Any, page_id: str, keep: int | None = None) -> None:
    keep = WIKI_REVISION_KEEP if keep is None else int(keep)
    row = conn.execute(
        """
        SELECT version FROM wiki_page_revisions
        WHERE page_id=? ORDER BY version DESC LIMIT 1 OFFSET ?
        """,
        (page_id, max(0, int(keep) - 1)),
    ).fetchone()
    if not row:
        return
    conn.execute(
        "DELETE FROM wiki_page_revisions WHERE page_id=? AND version<?",
        (page_id, int(row["version"] or 0)),
    )


def list_revisions(kb_id: str, slug: str, *, limit: int = 50) -> list[dict[str, Any]]:
    """某页的历史版本（新→旧），只回列表要用的摘要字段。"""
    with db_for_kb(kb_id) as conn:
        page = conn.execute(
            "SELECT id FROM wiki_pages WHERE kb_id=? AND slug=? AND deleted_at IS NULL",
            (kb_id, slug),
        ).fetchone()
        if not page:
            return []
        rows = conn.execute(
            """
            SELECT id, version, title, page_type, status, edit_source, editor_id,
                   created_at, length(body_md) AS body_len, substr(body_md, 1, 160) AS preview
            FROM wiki_page_revisions
            WHERE page_id=?
            ORDER BY version DESC
            LIMIT ?
            """,
            (str(page["id"]), int(limit)),
        ).fetchall()
    return [
        {
            "id": str(r["id"]),
            "version": int(r["version"] or 0),
            "title": str(r["title"] or ""),
            "pageType": str(r["page_type"] or ""),
            "status": str(r["status"] or ""),
            "editSource": str(r["edit_source"] or ""),
            "editorId": str(r["editor_id"] or ""),
            "createdAt": r["created_at"],
            "sizeBytes": int(r["body_len"] or 0),
            "preview": str(r["preview"] or ""),
        }
        for r in rows
    ]


def get_revision(kb_id: str, slug: str, version: int) -> dict[str, Any] | None:
    """单个历史版本的完整正文（回滚与预览都用它）。"""
    with db_for_kb(kb_id) as conn:
        row = conn.execute(
            """
            SELECT r.* FROM wiki_page_revisions r
            JOIN wiki_pages p ON p.id = r.page_id
            WHERE p.kb_id=? AND p.slug=? AND r.version=?
            """,
            (kb_id, slug, int(version)),
        ).fetchone()
    if not row:
        return None
    d = dict(row)
    return {
        "id": str(d["id"]),
        "version": int(d["version"] or 0),
        "title": str(d["title"] or ""),
        "bodyMd": str(d["body_md"] or ""),
        "summary": str(d["summary"] or ""),
        "pageType": str(d["page_type"] or ""),
        "status": str(d["status"] or ""),
        "aliases": _loads(d.get("aliases_json"), []),
        "editSource": str(d.get("edit_source") or ""),
        "editorId": str(d.get("editor_id") or ""),
        "createdAt": d.get("created_at"),
    }


def revert_to_version(
    kb_id: str, slug: str, version: int, *, editor_id: str = "local"
) -> dict[str, Any]:
    """回滚到某个历史版本：当前版本先入历史，再以旧正文写成新版本。"""
    rev = get_revision(kb_id, slug, version)
    if not rev:
        raise ValueError("revision not found")
    return upsert_page(
        kb_id=kb_id,
        slug=slug,
        title=rev["title"] or slug,
        page_type=rev["pageType"] or "concept",
        body_md=rev["bodyMd"],
        summary=rev["summary"],
        aliases=rev["aliases"] or None,
        edit_source="revert",
        editor_id=editor_id,
    )


def rebuild_link_index(kb_id: str) -> dict[str, Any]:
    """Finalize: recompute out_links from body and invert to in_links."""
    # ensure_index=False：重建链图时不要触发懒补建，收尾流程随后会统一 reindex。
    pages = list_pages(kb_id, ensure_index=False)
    outs: dict[str, list[str]] = {}
    ins: dict[str, list[str]] = {p["slug"]: [] for p in pages}
    for p in pages:
        links = extract_out_links(p.get("bodyMd") or "")
        # Keep only links that resolve to existing pages
        resolved = [s for s in links if s in ins]
        outs[p["slug"]] = resolved
        for target in resolved:
            if p["slug"] not in ins[target]:
                ins[target].append(p["slug"])
    now = utc_now()
    with db_for_kb(kb_id) as conn:
        for p in pages:
            slug = p["slug"]
            conn.execute(
                """
                UPDATE wiki_pages
                SET out_links_json=?, in_links_json=?, updated_at=?
                WHERE kb_id=? AND slug=? AND deleted_at IS NULL
                """,
                (
                    json.dumps(outs.get(slug) or [], ensure_ascii=False),
                    json.dumps(ins.get(slug) or [], ensure_ascii=False),
                    now,
                    kb_id,
                    slug,
                ),
            )
    return {"pageCount": len(pages), "edgeCount": sum(len(v) for v in outs.values())}


def graph_payload(
    kb_id: str,
    *,
    center_slug: str | None = None,
    depth: int = 1,
) -> dict[str, Any]:
    pages = list_pages(kb_id)
    by_slug = {p["slug"]: p for p in pages}
    depth = max(1, min(int(depth or 1), 3))

    if center_slug and center_slug in by_slug:
        keep: set[str] = {center_slug}
        frontier = {center_slug}
        for _ in range(depth):
            nxt: set[str] = set()
            for s in frontier:
                p = by_slug.get(s)
                if not p:
                    continue
                for t in (p.get("outLinks") or []) + (p.get("inLinks") or []):
                    if t not in keep and t in by_slug:
                        nxt.add(t)
            keep |= nxt
            frontier = nxt
        pages = [by_slug[s] for s in keep if s in by_slug]

    nodes = []
    edges = []
    seen_edge: set[tuple[str, str]] = set()
    for p in pages:
        nodes.append(
            {
                "id": p["slug"],
                "label": p["title"],
                "path": p["slug"],
                "category": p["pageType"],
                "pageType": p["pageType"],
            }
        )
        for t in p.get("outLinks") or []:
            key = (p["slug"], t)
            if key in seen_edge:
                continue
            if center_slug and t not in {n["id"] for n in nodes} and t not in by_slug:
                continue
            if any(n["id"] == t for n in nodes) or t in by_slug:
                if not any(n["id"] == t for n in nodes) and t in by_slug:
                    tp = by_slug[t]
                    nodes.append(
                        {
                            "id": tp["slug"],
                            "label": tp["title"],
                            "path": tp["slug"],
                            "category": tp["pageType"],
                            "pageType": tp["pageType"],
                        }
                    )
                edges.append({"source": p["slug"], "target": t, "type": "wiki"})
                seen_edge.add(key)
    # Filter edges to nodes present
    node_ids = {n["id"] for n in nodes}
    edges = [e for e in edges if e["source"] in node_ids and e["target"] in node_ids]
    return {
        "kbId": kb_id,
        "center": center_slug,
        "depth": depth,
        "nodes": nodes,
        "edges": edges,
        "nodeCount": len(nodes),
        "edgeCount": len(edges),
    }


def ensure_folder(kb_id: str, path: str, name: str | None = None) -> dict[str, Any]:
    path = str(path or "").strip("/").replace("\\", "/")
    if not path:
        raise ValueError("folder path required")
    now = utc_now()
    with db_for_kb(kb_id) as conn:
        row = conn.execute(
            "SELECT * FROM wiki_folders WHERE kb_id=? AND path=? AND deleted_at IS NULL",
            (kb_id, path),
        ).fetchone()
        if row:
            return dict(row)
        fid = new_id("wfd_")
        parent = "/".join(path.split("/")[:-1])
        parent_id = ""
        if parent:
            prow = conn.execute(
                "SELECT id FROM wiki_folders WHERE kb_id=? AND path=? AND deleted_at IS NULL",
                (kb_id, parent),
            ).fetchone()
            parent_id = prow["id"] if prow else ""
        conn.execute(
            """
            INSERT INTO wiki_folders(id, kb_id, parent_id, name, path, sort_order, created_at, updated_at)
            VALUES (?,?,?,?,?,0,?,?)
            """,
            (fid, kb_id, parent_id, name or path.split("/")[-1], path, now, now),
        )
        row = conn.execute("SELECT * FROM wiki_folders WHERE id=?", (fid,)).fetchone()
    return dict(row)


def list_folders(kb_id: str) -> list[dict[str, Any]]:
    with db_for_kb(kb_id) as conn:
        rows = conn.execute(
            """
            SELECT * FROM wiki_folders
            WHERE kb_id=? AND deleted_at IS NULL
            ORDER BY path ASC
            """,
            (kb_id,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "kbId": r["kb_id"],
            "parentId": r["parent_id"],
            "name": r["name"],
            "path": r["path"],
            "sortOrder": r["sort_order"],
        }
        for r in rows
    ]
