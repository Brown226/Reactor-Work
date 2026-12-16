"""Entity/relation extraction for the GraphRAG store.

Reuses :func:`knowledge_sidecar.owned.kg_pipeline.extract_triples_heuristic` for
the relation triples (one extractor, not two) and adds what retrieval needs:
an entity **type** per the 10-type taxonomy and bounded descriptions.

Typing here is deliberately rule-based and cheap. The LLM path in
``kg_pipeline`` yields better relations but no types, and paying a model call
per chunk is what the digest cache exists to avoid.

shortcut: ``person`` / ``product`` / ``event`` stay ``other`` on the heuristic
path — upgrade by asking the chat model for types in the same JSON call
(既有的 ``extract_triples_llm`` 加一个 ``type`` 字段即可).
"""

from __future__ import annotations

import logging
import re
from typing import Any

from knowledge_sidecar.owned.graph_store import MAX_NAME_CHARS, chunk_digest, normalize_key

logger = logging.getLogger("knowledge_sidecar.owned.graph_extract")

ENTITY_TYPES = (
    "person",
    "organization",
    "location",
    "product",
    "technology",
    "event",
    "document",
    "concept",
    "time",
    "other",
)

MAX_ENTITIES_PER_CHUNK = 15
MAX_RELATIONS_PER_CHUNK = 20

_ORG_SUFFIX = (
    "公司",
    "集团",
    "部门",
    "事业部",
    "中心",
    "研究院",
    "学院",
    "大学",
    "银行",
    "局",
    "委员会",
    "团队",
    "工作室",
    "实验室",
)
_LOCATION_SUFFIX = ("省", "市", "县", "区", "镇", "村", "路", "街道", "园区", "基地", "港")
_DOC_SUFFIX = (".md", ".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".json", ".yaml", ".yml")
_TIME_RE = re.compile(
    r"^(?:\d{4}年(?:\d{1,2}月)?(?:\d{1,2}日)?|\d{4}-\d{2}(?:-\d{2})?|\d{1,2}月\d{1,2}日|第[一二三四五六七八九十\d]+季度|本周|上周|下周|本月|上月)$"
)
_TECH_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.+#-]{1,30}$")

# The shared heuristic extractor matches on these words, so they also leak out
# as "entities"（"是基于" → 实体「基于」）. They carry no retrieval value and
# would become permanent junk nodes, so they are dropped at this layer instead
# of changing the extractor every other caller relies on.
_RELATION_WORDS = frozenset(
    {"是", "为", "属于", "包含", "依赖", "调用", "使用", "基于", "相关", "和", "与", "及", "的"}
)


def classify_entity(name: str) -> str:
    """Best-effort type for a surface form (see module docstring for limits)."""
    text = str(name or "").strip()
    if not text:
        return "other"
    if _TIME_RE.match(text):
        return "time"
    lowered = text.lower()
    if lowered.endswith(_DOC_SUFFIX):
        return "document"
    if text.startswith("《") and text.endswith("》"):
        return "document"
    if any(text.endswith(suffix) for suffix in _ORG_SUFFIX):
        return "organization"
    if any(text.endswith(suffix) for suffix in _LOCATION_SUFFIX) and len(text) <= 12:
        return "location"
    if _TECH_RE.match(text):
        # ASCII identifiers with a digit/dot/#/+ are code, not prose.
        return "technology" if re.search(r"[0-9.#+]", text) or text.islower() else "concept"
    return "concept"


def extract_graph_result(text: str) -> dict[str, list[dict[str, Any]]]:
    """One chunk → ``{"entities": [...], "relations": [...]}`` (bounded)."""
    # Lazy import: kg_pipeline pulls the job runtime, which this pure extractor
    # should not drag into every caller (and keeps the module importable alone).
    from knowledge_sidecar.owned.kg_pipeline import extract_triples_heuristic

    body = str(text or "").strip()
    if not body:
        return {"entities": [], "relations": []}

    triples = extract_triples_heuristic(body)[:MAX_RELATIONS_PER_CHUNK]

    entities: list[dict[str, Any]] = []
    seen: set[str] = set()
    for source, _relation, target in triples:
        for name in (source, target):
            cleaned = str(name or "").strip()[:MAX_NAME_CHARS]
            if cleaned in _RELATION_WORDS:
                continue
            key = normalize_key(cleaned)
            if not key or key in seen:
                continue
            seen.add(key)
            entities.append(
                {
                    "name": cleaned,
                    "type": classify_entity(cleaned),
                    "description": "",
                }
            )
            if len(entities) >= MAX_ENTITIES_PER_CHUNK:
                break
        if len(entities) >= MAX_ENTITIES_PER_CHUNK:
            break

    relations = [
        {"source": source, "target": target, "relation": relation, "strength": 1.0}
        for source, relation, target in triples
        if str(source).strip() not in _RELATION_WORDS and str(target).strip() not in _RELATION_WORDS
    ]
    return {"entities": entities, "relations": relations}


# 抽取器版本：进 digest，换抽取器（启发式 → 模型）时旧缓存自动失效，
# 否则重建会用回"全是 concept 碎片"的老结果，看起来像改了没生效。
# v3（2026-12-13）：模型路径从桩改成真实 HTTP 调用，必须让 v2 的启发式缓存作废。
_EXTRACTOR_VERSION = "v3"


def digest_of(text: str) -> str:
    return chunk_digest(f"{_EXTRACTOR_VERSION}|{text}")


# ---------------------------------------------------------------------------
# LLM 抽取（2026-12-13）
#
# 启发式在这类中文产品文档上只能切出「首次登录或」「内容就」这种碎片，
# 类型一律 concept，关系一律 相关 —— 画布再好看也没语义。这里加一条
# 「模型优先」的路径：一次 4 个分块，让模型按 10 类实体 + 简短关系词输出
# JSON；模型不可用/JSON 不合法时逐块回落启发式，任务不会因此失败。
# ---------------------------------------------------------------------------

_LLM_BATCH_CHUNKS = 4
_LLM_TIMEOUT_SEC = 90
_LLM_CONCURRENCY = 3
# 连续多少批「模型一次都没命中」就判定模型不可用，后续分块直接走启发式。
# 不加这条时，模型端点不通 = 每批等 90s × 最多 50 批 ≈ 75 分钟一个任务，
# 期间事件循环被反复占用，整个知识库的读接口都会跟着超时。
_LLM_FAIL_FAST_BATCHES = 2
# 同类失败只记一次日志用。
_warned_keys: set[str] = set()
# 最近一次模型调用失败的原因。建图收尾时拼进 job 进度，界面上直接看得到
# ——否则「模型没生效」和「模型调不通」在 UI 上长得一模一样。
_last_llm_error: str = ""
# 真正走通模型的批次数。原来的统计用「这批有没有实体」来判，可启发式也会产
# 实体，于是「模型 12 块」这种数字是假的 —— 看着像模型生效了，其实全是碎片。
_model_batch_hits: int = 0

_GRAPH_PROMPT = """你是知识图谱抽取器。下面有若干编号分块，来自企业知识库文档。

对每个分块，抽取能在检索中被复用的事实，输出严格 JSON（不要代码块、不要解释）：
{"items":[{"i":1,"entities":[{"name":"...","type":"person|organization|location|product|technology|event|document|concept|time|other","desc":"不超过40字"}],"relations":[{"source":"实体名","relation":"2-6字动词短语","target":"实体名"}]}]}

要求：
1. 实体名必须是文中出现的完整名词短语（产品名、系统名、模块名、角色、指标、规范名），不要切半句，不要代词、虚词、数字碎片。
2. 每个分块最多 8 个实体、6 条关系；没有可复用事实就返回空数组。
3. relations 的 source/target 必须出现在该分块的 entities 里。
4. 关系词用「依赖/属于/包含/要求/替代/用于/产生」这类动词，别用「相关」。
5. 只输出 JSON。

分块：
"""


def _strip_json(text: str) -> str:
    body = str(text or "").strip()
    if body.startswith("```"):
        body = re.sub(r"^```[a-zA-Z]*\s*", "", body)
        body = re.sub(r"\s*```$", "", body)
    start = body.find("{")
    end = body.rfind("}")
    if start >= 0 and end > start:
        body = body[start : end + 1]
    return body.strip()


def _coerce_entities(raw: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:MAX_NAME_CHARS]
        if not name or name in _RELATION_WORDS:
            continue
        key = normalize_key(name)
        if not key or key in seen:
            continue
        seen.add(key)
        etype = str(item.get("type") or "").strip().lower()
        out.append(
            {
                "name": name,
                "type": etype if etype in ENTITY_TYPES else classify_entity(name),
                "description": str(item.get("desc") or item.get("description") or "").strip()[:80],
            }
        )
        if len(out) >= MAX_ENTITIES_PER_CHUNK:
            break
    return out


def _coerce_relations(raw: Any, entities: list[dict[str, Any]]) -> list[dict[str, Any]]:
    allowed = {normalize_key(e["name"]) for e in entities}
    out: list[dict[str, Any]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        source = str(item.get("source") or "").strip()[:MAX_NAME_CHARS]
        target = str(item.get("target") or "").strip()[:MAX_NAME_CHARS]
        relation = str(item.get("relation") or "").strip()[:12]
        if not source or not target or not relation or source == target:
            continue
        if normalize_key(source) not in allowed or normalize_key(target) not in allowed:
            continue
        if source in _RELATION_WORDS or target in _RELATION_WORDS:
            continue
        out.append({"source": source, "target": target, "relation": relation, "strength": 1.0})
        if len(out) >= MAX_RELATIONS_PER_CHUNK:
            break
    return out


def _warn_once(key: str, message: str, *args: Any) -> None:
    """同一类失败只记一次日志，避免一个建图任务刷几百行。"""
    global _last_llm_error
    _last_llm_error = str(args[0]) if args else message
    if key in _warned_keys:
        return
    _warned_keys.add(key)
    logger.warning(message, *args)


def last_llm_error() -> str:
    """最近一次模型调用失败原因（"" 表示没失败过）。"""
    return _last_llm_error


async def extract_graph_batch_llm(texts: list[str]) -> list[dict[str, Any]] | None:
    """一次问模型 4 个分块；任何异常返回 None，由调用方回落启发式。"""
    import asyncio
    import json

    body = "\n\n".join(
        f"[分块 {i + 1}]\n{str(text or '')[:1800]}" for i, text in enumerate(texts)
    )
    try:
        from knowledge_sidecar.owned import chat_invoke

        # 原来是 create_chat_model + ainvoke_internal_chat_model —— 本仓这两个
        # 都是「故意留空」的桩，一调用就 NotImplementedError 被下面 except 吞掉，
        # 于是永远回落启发式。改为直连 OpenAI 兼容端点（端点/密钥来自
        # settings.get_model_spec()，即 Host 下发的 chat 条目）。
        text_out = await asyncio.wait_for(
            chat_invoke.acomplete(
                [{"role": "user", "content": _GRAPH_PROMPT + body}],
                timeout=_LLM_TIMEOUT_SEC,
            ),
            timeout=_LLM_TIMEOUT_SEC + 5,
        )
        payload = json.loads(_strip_json(text_out))
    except Exception as exc:
        # 回落是设计好的，但**必须留痕**：没有日志时「模型没生效」和
        # 「模型调不通」在界面上长得一模一样（都是清一色 concept）。
        _warn_once(type(exc).__name__ + str(exc)[:80], "图谱抽取调用模型失败，本批回落启发式：%s", exc)
        return None

    items = payload.get("items") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return None
    by_index: dict[int, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            idx = int(item.get("i"))
        except Exception:
            continue
        entities = _coerce_entities(item.get("entities"))
        by_index[idx] = {
            "entities": entities,
            "relations": _coerce_relations(item.get("relations"), entities),
        }

    results: list[dict[str, Any]] = []
    global _model_batch_hits
    for i, text in enumerate(texts):
        hit = by_index.get(i + 1)
        if hit is None:
            # 模型漏了某一块：用启发式补这一块，而不是整批作废。
            # （原实现「少一块就整批回落」，只要模型少写一个 item，4 块全白跑。）
            results.append(extract_graph_result(text))
            continue
        results.append(hit)
    _model_batch_hits += 1
    return results


async def extract_graph_chunks(texts: list[str]) -> list[dict[str, Any]]:
    """模型优先、启发式兜底；返回与输入等长的结果数组。"""
    import asyncio

    if not texts:
        return []
    if len(texts) > 1:
        batch = await extract_graph_batch_llm(texts)
        if batch is not None:
            return batch

    semaphore = asyncio.Semaphore(_LLM_CONCURRENCY)

    async def one(text: str) -> dict[str, Any]:
        async with semaphore:
            single = await extract_graph_batch_llm([text])
        return single[0] if single else extract_graph_result(text)

    return list(await asyncio.gather(*(one(t) for t in texts)))




# ---------------------------------------------------------------------------
# Job runner
# ---------------------------------------------------------------------------

# One job stays well under a minute on a laptop; a big KB is rebuilt by
# queueing several jobs rather than one hour-long transaction.
_MAX_CHUNKS_PER_JOB = 200


def _graph_enabled(kb_id: str) -> bool:
    """该库是否开启了实体图。读不到时按「开启」处理，避免误伤正常库。"""
    try:
        from knowledge_sidecar.owned.db import db

        with db() as conn:
            row = conn.execute(
                "SELECT graph_enabled FROM kb_bases WHERE id=?", (kb_id,)
            ).fetchone()
        if row is None:
            return False
        return int(row[0] or 0) == 1
    except Exception:
        logger.debug("graph_enabled lookup failed kb=%s", kb_id, exc_info=True)
        return True


def enqueue_graph_extract(
    kb_id: str, *, doc_id: str | None = None, force: bool = False
) -> dict[str, Any]:
    """排一次抽取任务。``force`` 用来「重建」：跳过 graph_docs 已 ready 的过滤。

    2026-12-13：原来点「抽取实体」时会因为整库都 ready 而立刻返回「完成」，
    看起来像按钮没反应；重建必须能重扫全部已启用的分块。
    """
    from knowledge_sidecar.owned import jobs

    return jobs.enqueue(
        kb_id=kb_id,
        doc_id=doc_id,
        type="graph_extract",
        priority=250,
        payload={"force": True} if force else {},
    )


def ensure_backfill(kb_id: str) -> dict[str, Any] | None:
    """存量库补建实体图（2026-12-13）。

    原来只有「文档入库完成」时才排抽取任务，早期建好的库永远不会被抽，
    表现就是索引就绪、实体图 0 节点。打开图谱时兜一次：库里有分块、但
    graph_docs 一条 ready 都没有、也没有在跑的 graph_extract 任务，就排一次整库任务。
    """
    from knowledge_sidecar.owned import jobs
    from knowledge_sidecar.owned.graph_store import ensure_graph_schema
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    # 没开图谱的库不该补建（2026-12-14）：内置用户指南的 graph_enabled=0，
    # 之前这里不看开关，只要「有分块、没 ready 的图文档」就一直排任务；
    # 而模型不通时任务永远建不出 ready，于是每次看图都重新排一次，
    # 变成永不结束的重建循环（也是「每次都要重新生成」的直接来源）。
    if not _graph_enabled(kb_id):
        return None

    with db_for_kb(kb_id) as conn:
        ensure_graph_schema(conn)
        row = conn.execute(
            "SELECT COUNT(*) FROM kb_chunks WHERE kb_id=? AND enabled=1", (kb_id,)
        ).fetchone()
        total = int(row[0] or 0) if row else 0
        if total <= 0:
            return None
        row = conn.execute(
            "SELECT COUNT(*) FROM graph_docs WHERE kb_id=? AND status='ready'", (kb_id,)
        ).fetchone()
        if int(row[0] or 0) > 0:
            return None

    active = jobs.list_jobs(kb_id, limit=50, states=["pending", "running"])
    if any(str(job.get("type")) == "graph_extract" for job in active):
        return None
    return enqueue_graph_extract(kb_id)


async def run_graph_extract(job: dict[str, Any]) -> None:
    """Extract every enabled chunk of a doc (or a KB) into the GraphRAG store."""
    from knowledge_sidecar.owned import jobs
    from knowledge_sidecar.owned.graph_store import (
        cached_chunk_result,
        clear_kb_graph,
        ensure_graph_schema,
        save_chunk_result,
        set_doc_status,
    )
    from knowledge_sidecar.owned.ids import utc_now
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    job_id = job["id"]
    kb_id = job["kb_id"]
    doc_id = job.get("doc_id")

    force = bool((job.get("payload") or {}).get("force"))
    if force:
        # 重建：不看 graph_docs 状态，全部已启用分块都重扫（缓存按 digest 复用）。
        sql = (
            "SELECT c.id, c.doc_id, c.content FROM kb_chunks c"
            " WHERE c.kb_id=? AND c.enabled=1"
        )
    else:
        sql = (
            "SELECT c.id, c.doc_id, c.content FROM kb_chunks c"
            " LEFT JOIN graph_docs d ON d.kb_id=c.kb_id AND d.doc_id=c.doc_id"
            " WHERE c.kb_id=? AND c.enabled=1 AND (d.status IS NULL OR d.status!='ready')"
        )
    args: tuple[Any, ...] = (kb_id,)
    if doc_id:
        sql += " AND c.doc_id=?"
        args = (kb_id, doc_id)
    sql += " ORDER BY c.ordinal LIMIT ?"
    args = (*args, _MAX_CHUNKS_PER_JOB)

    with db_for_kb(kb_id) as conn:
        ensure_graph_schema(conn)
        # 整库重建：先清空旧派生数据。抽取结果是合并写入（只增不删），不清就会
        # 把上一代抽取器（启发式碎片）的节点永久留在图上。
        if force and not doc_id:
            clear_kb_graph(conn, kb_id)
        chunks = conn.execute(sql, args).fetchall()

    if not chunks:
        jobs.update_progress(
            job_id,
            {"phase": "done", "percent": 100, "message": "没有可抽取的分块（先建立索引）"},
        )
        return

    total = max(1, len(chunks))
    reused = 0
    extracted = 0
    model_batches_before = _model_batch_hits
    batches = 0
    per_doc: dict[str, int] = {}

    with db_for_kb(kb_id) as conn:
        ensure_graph_schema(conn)
        per_doc: dict[str, int] = {}
        pending: list[Any] = []
        for i, ch in enumerate(chunks):
            text = ch["content"] or ""
            digest = digest_of(text)
            if cached_chunk_result(conn, kb_id, digest) is not None:
                reused += 1
                owner = ch["doc_id"]
                per_doc[owner] = per_doc.get(owner, 0) + 1
            else:
                pending.append((ch, digest))
            jobs.update_progress(
                job_id,
                {
                    "phase": "graph_extract",
                    "percent": 5 + int(80 * (i + 1) / total),
                    "message": f"检查缓存 {i + 1}/{total}（命中 {reused}）",
                },
            )

        # 模型优先：按批喂给 chat model；一批里只要有一块解析失败就整批回落
        # 启发式（extract_graph_chunks 内部处理），因此这里的质量是「整批同源」。
        #
        # 熔断（2026-12-14）：模型端点不通时，逐批重试会把这个任务拖到一个多小时，
        # 期间同步的图写入持续占用事件循环，读接口（wiki / graph / bases）跟着超时。
        # 连续 _LLM_FAIL_FAST_BATCHES 批都没命中就判定不可用，剩余分块一次性走启发式。
        llm_usable = True
        llm_misses = 0
        for start in range(0, len(pending), _LLM_BATCH_CHUNKS):
            group = pending[start : start + _LLM_BATCH_CHUNKS]
            batches += 1
            if llm_usable:
                results = await extract_graph_chunks(
                    [str((c and c["content"]) or "") for c, _ in group]
                )
                if _model_batch_hits == model_batches_before:
                    llm_misses += 1
                    if llm_misses >= _LLM_FAIL_FAST_BATCHES:
                        llm_usable = False
                        logger.warning(
                            "图谱抽取连续 %s 批未命中模型，剩余分块改走启发式 kb=%s",
                            llm_misses,
                            kb_id,
                        )
            else:
                # 模型已判定不可用：直接启发式，不再为每批付一次超时。
                results = [
                    extract_graph_result(str((c and c["content"]) or "")) for c, _ in group
                ]
            for (ch, digest), result in zip(group, results):
                save_chunk_result(
                    conn,
                    kb_id=kb_id,
                    doc_id=ch["doc_id"],
                    digest=digest,
                    entities=result["entities"],
                    relations=result["relations"],
                    chunk_id=ch["id"],
                    now=utc_now(),
                )
                extracted += 1
                owner = ch["doc_id"]
                per_doc[owner] = per_doc.get(owner, 0) + 1
            jobs.update_progress(
                job_id,
                {
                    "phase": "graph_extract",
                    "percent": 85 + int(12 * (start + len(group)) / max(1, len(pending))),
                    "message": f"抽取 {min(start + len(group), len(pending))}/{len(pending)}"
                    f"（模型 {_model_batch_hits - model_batches_before}/{batches} 批 / 缓存 {reused} 块）",
                },
            )
        for owner, count in per_doc.items():
            set_doc_status(
                conn,
                kb_id=kb_id,
                doc_id=owner,
                status="ready",
                chunks_done=count,
                now=utc_now(),
            )

    model_batches = _model_batch_hits - model_batches_before
    message = (
        f"实体图完成：新抽取 {extracted} 块（模型 {model_batches}/{batches} 批），复用缓存 {reused} 块"
    )
    if batches and model_batches == 0 and _last_llm_error:
        # 一条能直接定位问题的线索：否则用户只看到「完成了」，图上还是清一色 concept。
        message += f"；模型调用失败：{_last_llm_error[:160]}"
    # 自动续建（2026-12-13）：一次任务只扫 200 块，大库本来要人工点好几次
    # 「抽取实体」。整库级任务收尾时若还有没建过的分块，就再排一个；
    # 单文档任务不续建，避免与整库任务互相排队。
    #
    # 进度闸门（2026-12-14）：**本次一块都没写成功**时不再续建。否则一个
    # 「抽不动」的库会自己喂自己——每轮都留同样多的 left，串成永不结束的
    # 重建链，用户看到的就是「每次打开都在重新生成」。
    if not doc_id and _graph_enabled(kb_id) and (extracted > 0 or reused > 0):
        with db_for_kb(kb_id) as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM kb_chunks c"
                " LEFT JOIN graph_docs d ON d.kb_id=c.kb_id AND d.doc_id=c.doc_id"
                " WHERE c.kb_id=? AND c.enabled=1 AND (d.status IS NULL OR d.status!='ready')",
                (kb_id,),
            ).fetchone()
            left = int(row[0] or 0) if row else 0
        if left:
            enqueue_graph_extract(kb_id, force=force)
            message += f"；剩余 {left} 块已自动续建"

    jobs.update_progress(
        job_id,
        {
            "phase": "done",
            "percent": 100,
            "message": message,
        },
    )

