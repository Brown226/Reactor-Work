"""Wiki ingest / finalize jobs (Phase B, no Redis)."""

from __future__ import annotations

import logging
import re
from typing import Any

from knowledge_sidecar.owned import jobs, wiki
from knowledge_sidecar.owned.db import db
from knowledge_sidecar.owned.ids import utc_now
from knowledge_sidecar.owned.kb_conn import db_for_kb

logger = logging.getLogger(__name__)

_HEADING_RE = re.compile(r"^#{1,3}\s+(.+)$", re.MULTILINE)
_HEADING_PREFIX_RE = re.compile(r"^[一二三四五六七八九十百0-9]+[、.．)）]\s*")
_CONCEPT_STOPWORDS = (
    "是什么",
    "何时用",
    "怎么用",
    "如何用",
    "步骤",
    "上手",
    "目录",
    "前言",
    "背景",
    "概述",
    "总结",
    "相关",
    "参考",
    "附录",
    "说明",
)


def _is_meaningful_concept(title: str) -> bool:
    """过滤序号标题和「一、是什么」这类没有信息量的 heading。"""
    cleaned = _HEADING_PREFIX_RE.sub("", (title or "").strip())
    if len(cleaned) < 4:
        return False
    if not re.search(r"[\w\u4e00-\u9fff]", cleaned):
        return False
    return not any(word in cleaned for word in _CONCEPT_STOPWORDS)


def _slugify_concept(title: str) -> str:
    # 标题归一化（剥序号/标点）后统一走 wiki.slugify_concept，避免两套规则漂移。
    return wiki.slugify_concept(wiki.normalize_concept_title(title))


def _doc_body(doc_id: str, *, limit: int = 6000) -> str:
    from knowledge_sidecar.owned.service import _kb_id_for_doc

    kid = _kb_id_for_doc(doc_id)
    if not kid:
        return ""
    with db_for_kb(kid) as conn:
        rows = conn.execute(
            "SELECT content FROM kb_chunks WHERE doc_id=? AND enabled=1 ORDER BY ordinal",
            (doc_id,),
        ).fetchall()
    return "\n\n".join(str(r["content"] or "") for r in rows).strip()[:limit]


async def _generate_doc_summary(title: str, body: str) -> str:
    """调用默认摘要/问答模型生成 3～8 句摘要；不可用时返回空串走摘录兜底。"""
    if not body.strip():
        return ""
    prompt = (
        "请为以下知识库文档写 3～8 句中文摘要。点出主题、关键实体与表格/结论要点；"
        "禁止臆造未出现的信息。只输出摘要正文。\n\n"
        f"标题：{title}\n\n正文：\n{body[:6000]}"
    )
    try:
        from knowledge_sidecar.evoflow.context.internal_model_invoke import (
            ainvoke_internal_chat_model,
        )
        from knowledge_sidecar.evoflow.models import create_chat_model
        from knowledge_sidecar.owned import settings as owned_settings

        model = create_chat_model(
            name=owned_settings.resolve_chat_model_name() or None,
            thinking_enabled=False,
            invocation_kind="kb_wiki_summary",
        )
        resp = await ainvoke_internal_chat_model(model, [{"role": "user", "content": prompt}])
        text = str(getattr(resp, "content", "") or resp).strip()
        return text[:2000]
    except Exception as exc:
        logger.info("wiki summary fallback to excerpt: %s", exc)
        return ""


def _doc_excerpt(doc_id: str, *, limit: int = 1200) -> str:
    from knowledge_sidecar.owned.service import _kb_id_for_doc

    kid = _kb_id_for_doc(doc_id)
    if not kid:
        return ""
    with db_for_kb(kid) as conn:
        rows = conn.execute(
            """
            SELECT content FROM kb_chunks
            WHERE doc_id=? AND enabled=1
            ORDER BY ordinal LIMIT 4
            """,
            (doc_id,),
        ).fetchall()
    parts = [str(r["content"] or "") for r in rows]
    text = "\n\n".join(parts).strip()
    return text[:limit]


async def run_wiki_ingest(job: dict[str, Any]) -> None:
    """Build/refresh summary (+ light concept) wiki pages for a KB or single doc."""
    job_id = job["id"]
    kb_id = job["kb_id"]
    doc_id = job.get("doc_id")
    jobs.update_progress(job_id, {"phase": "wiki_ingest", "percent": 10, "message": "生成 Wiki 页面"})

    # Registry row is central; documents are KB-local.
    with db() as conn:
        base = conn.execute("SELECT * FROM kb_bases WHERE id=? AND deleted_at IS NULL", (kb_id,)).fetchone()
    if not base:
        raise ValueError("knowledge base not found")
    with db_for_kb(str(job.get("kb_id") or "")) as conn:
        if doc_id:
            docs = conn.execute(
                """
                SELECT * FROM kb_documents
                WHERE id=? AND kb_id=? AND deleted_at IS NULL AND parse_status='completed'
                """,
                (doc_id, kb_id),
            ).fetchall()
        else:
            docs = conn.execute(
                """
                SELECT * FROM kb_documents
                WHERE kb_id=? AND deleted_at IS NULL AND parse_status='completed'
                ORDER BY updated_at DESC
                """,
                (kb_id,),
            ).fetchall()

    wiki.ensure_folder(kb_id, "summary", name="文档摘要")
    wiki.ensure_folder(kb_id, "concept", name="概念")

    summary_slugs: list[tuple[str, str]] = []
    total = max(1, len(docs))
    force = bool((job.get("payload") or {}).get("force", True))
    for i, doc in enumerate(docs):
        d = dict(doc)
        did = d["id"]
        title = d.get("title") or d.get("file_name") or did
        slug = f"summary/{did}"
        # 增量：页面比文档新、且不是强制重建时直接复用，不重复生成摘要。
        existing = wiki.get_page(kb_id, slug)
        if (
            not force
            and existing
            and str(existing.get("updatedAt") or "") >= str(d.get("updated_at") or "")
        ):
            summary_slugs.append((slug, str(existing.get("title") or title)))
            continue
        body = _doc_body(did)
        summary = (d.get("summary_text") or "").strip()
        if not summary:
            jobs.update_progress(
                job_id,
                {
                    "phase": "wiki_summary",
                    "percent": 10 + int(20 * i / total),
                    "message": f"生成摘要 {i + 1}/{total}",
                },
            )
            summary = await _generate_doc_summary(title, body)
        excerpt = body[:1200] if body else _doc_excerpt(did)
        body_parts = [
            f"# {title}",
            "",
            f"> 来源文档：`{d.get('file_name') or did}`",
            "",
        ]
        if summary:
            body_parts.extend(["## 摘要", "", summary, ""])
        if excerpt:
            body_parts.extend(["## 摘录", "", excerpt, ""])
        body_parts.extend(
            [
                "## 导航",
                "",
                "- 返回 [[index|知识库索引]]",
                "",
            ]
        )
        # Concept stubs from first meaningful headings in excerpt.
        # 过滤序号/「是什么/何时用」这类无信息标题，避免生成一堆空概念页。
        headings = [
            h.strip()
            for h in _HEADING_RE.findall(excerpt)
            if _is_meaningful_concept(h)
        ][:5]
        concept_links: list[str] = []
        for h in headings:
            cslug = wiki.concept_slug(h)
            concept_links.append(f"- [[{cslug}|{h}]]")
            # 概念页至少给一段来源文字，不能只有链接。
            concept_body = summary[:300] if summary else excerpt[:300]
            # 跨文档聚合：同一个概念被多篇文档提到时并成一页，来源取并集，
            # 而不是后写的把前一篇覆盖掉（2026-12-13）。
            wiki.merge_concept_from_doc(
                kb_id=kb_id,
                title=h,
                doc_id=did,
                doc_title=title,
                snippet=concept_body,
                summary=concept_body[:200],
                # 批量生成阶段先不建检索索引，收尾时由 finalize 一次性重建。
                index=False,
            )
        if concept_links:
            body_parts.extend(["## 相关概念", "", *concept_links, ""])

        wiki.upsert_page(
            kb_id=kb_id,
            slug=slug,
            title=title,
            page_type="summary",
            body_md="\n".join(body_parts),
            summary=summary[:500] if summary else (excerpt[:240] if excerpt else ""),
            source_refs=[f"{did}|{title}"],
            edit_source="pipeline",
            index=False,
        )
        summary_slugs.append((slug, title))
        jobs.update_progress(
            job_id,
            {
                "phase": "wiki_ingest",
                "percent": 10 + int(70 * (i + 1) / total),
                "message": f"Wiki 页面 {i + 1}/{total}",
            },
        )

    # Index page
    lines = ["# 知识库索引", "", f"共 {len(summary_slugs)} 篇文档摘要。", "", "## 文档", ""]
    for slug, title in summary_slugs:
        lines.append(f"- [[{slug}|{title}]]")
    lines.extend(["", "## 说明", "", "本索引由 EvoFlow Wiki 管线自动生成；可手动编辑页面正文。", ""])
    # Also list existing summary pages if rebuild without docs filter emptied
    if not summary_slugs:
        for p in wiki.list_pages(kb_id, page_type="summary"):
            lines.append(f"- [[{p['slug']}|{p['title']}]]")
            summary_slugs.append((p["slug"], p["title"]))

    wiki.upsert_page(
        kb_id=kb_id,
        slug="index",
        title="知识库索引",
        page_type="index",
        body_md="\n".join(lines),
        summary="Wiki 总索引",
        edit_source="pipeline",
        index=False,
    )

    # Enable wiki flag on the registry row (central DB).
    with db() as conn:
        conn.execute(
            "UPDATE kb_bases SET wiki_enabled=1, updated_at=? WHERE id=?",
            (utc_now(), kb_id),
        )

    # Chain finalize
    jobs.enqueue(kb_id=kb_id, doc_id=None, type="wiki_finalize", priority=250)
    jobs.update_progress(job_id, {"phase": "done", "percent": 100, "message": f"已生成 {len(summary_slugs)} 篇摘要页"})


async def run_wiki_finalize(job: dict[str, Any]) -> None:
    job_id = job["id"]
    kb_id = job["kb_id"]
    jobs.update_progress(job_id, {"phase": "wiki_finalize", "percent": 20, "message": "合并重复概念页"})
    merged = wiki.merge_duplicate_concepts(kb_id)
    jobs.update_progress(job_id, {"phase": "wiki_finalize", "percent": 30, "message": "重建链接图"})
    stats = wiki.rebuild_link_index(kb_id)
    # Wiki → 检索索引（2026-12-13）：把每个页面写成一篇合成文档 + chunk，
    # 让问答和检索能命中整理好的知识页，而不是只有原始文档碎片。
    jobs.update_progress(job_id, {"phase": "wiki_index", "percent": 60, "message": "建立 Wiki 检索索引"})
    from knowledge_sidecar.owned import wiki_index

    pages = wiki_index.reindex_kb(kb_id)
    jobs.update_progress(job_id, {"phase": "wiki_index", "percent": 80, "message": "向量化 Wiki 页"})
    chunks = await wiki_index.embed_pending(kb_id)
    jobs.update_progress(
        job_id,
        {
            "phase": "done",
            "percent": 100,
            "message": (
                f"链接图完成 pages={stats['pageCount']} edges={stats['edgeCount']}"
                f"{f'；合并重复概念 {merged} 页' if merged else ''}；"
                f"已索引 {pages} 页 / {chunks} 块"
            ),
        },
    )


def enqueue_wiki_rebuild(
    kb_id: str, *, doc_id: str | None = None, force: bool = True
) -> dict[str, Any]:
    """force=True 时全部重写；False 时跳过未变化的文档，供索引流程增量触发。"""
    return jobs.enqueue(
        kb_id=kb_id,
        doc_id=doc_id,
        type="wiki_ingest",
        priority=220,
        payload={"force": force},
    )
