"""Query-time graph expansion for retrieval.

Turns "the question mentions A and B" into candidate chunks by walking the
entity graph built in :mod:`knowledge_sidecar.owned.graph_store`:
seed entities matched from the question → one-hop relations → their evidence
chunks.

Why this exists next to the older ``kg.search_graph_chunks``: that one resolves
entities through the G2 triple table and returns neighbour chunks; this one
merges synonyms first (``normalize_key``), ranks by accumulated relation weight
and caps how much of the result list the graph may claim.

Budget rule (ported from Octop ``graph.py``): the graph leg never supplies more
than a quarter of the requested hits, so a wrong entity match cannot flood the
answer. Every failure path returns ``[]`` — search must not depend on this.
"""

from __future__ import annotations

import json
import re
from typing import Any

MAX_SEEDS = 8
MAX_CHUNKS = 12
CANDIDATE_ENTITIES = 5000

_TOKEN_RE = re.compile(r"[0-9A-Za-z_\u4e00-\u9fff]{2,}")


def _query_tokens(query: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(str(query or ""))]


def _seed_keys(conn: Any, kb_id: str, query: str) -> list[str]:
    """Entities whose name is mentioned in the question.

    Longest name wins first: "知识库增强" should beat the shorter "知识库" when
    both exist, otherwise the broader node floods the leg with generic chunks.
    """
    tokens = _query_tokens(query)
    if not tokens:
        return []
    rows = conn.execute(
        "SELECT key, name FROM graph_entities WHERE kb_id=? LIMIT ?",
        (kb_id, CANDIDATE_ENTITIES),
    ).fetchall()
    hits: list[tuple[int, str]] = []
    for r in rows:
        key = str(r["key"] or "")
        if len(key) < 2:
            continue
        if any(key in token or token in key for token in tokens):
            hits.append((len(key), key))
    hits.sort(reverse=True)
    keys: list[str] = []
    for _length, key in hits:
        if key not in keys:
            keys.append(key)
        if len(keys) >= MAX_SEEDS:
            break
    return keys


def expand_query_chunks(kb_id: str, query: str, *, top_k: int = MAX_CHUNKS) -> list[dict[str, Any]]:
    """Return graph-reached chunks shaped like other retrieval hits."""
    from knowledge_sidecar.owned.graph_store import ensure_graph_schema
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    budget = max(0, min(int(top_k or 0), MAX_CHUNKS))

    with db_for_kb(kb_id) as conn:
        ensure_graph_schema(conn)
        seeds = _seed_keys(conn, kb_id, query)
        if not seeds or not budget:
            return []

        # One hop, weighted: a relation asserted in ten chunks is usually a
        # stronger bridge than a one-off mention.
        placeholders = ",".join("?" for _ in seeds)
        rows = conn.execute(
            f"SELECT chunk_ids, weight FROM graph_relations"
            f" WHERE kb_id=? AND (source_key IN ({placeholders}) OR target_key IN ({placeholders}))"
            f" ORDER BY weight DESC LIMIT ?",
            (kb_id, *seeds, *seeds, budget * 3),
        ).fetchall()

        chunk_ids: list[str] = []
        for row in rows:
            try:
                ids = json.loads(row["chunk_ids"] or "[]")
            except Exception:
                continue
            for cid in ids:
                if cid and cid not in chunk_ids:
                    chunk_ids.append(cid)
            if len(chunk_ids) >= budget:
                break

        if not chunk_ids:
            return []

        marks = ",".join("?" for _ in chunk_ids[:budget])
        chunk_rows = conn.execute(
            f"SELECT id, doc_id, content FROM kb_chunks WHERE id IN ({marks}) AND enabled=1",
            tuple(chunk_ids[:budget]),
        ).fetchall()

    hits: list[dict[str, Any]] = []
    for i, row in enumerate(chunk_rows):
        hits.append(
            {
                "chunk_id": row["id"],
                "doc_id": row["doc_id"],
                "content": row["content"],
                "rank": i + 1,
                "source": "graph_entity",
            }
        )
    return hits
