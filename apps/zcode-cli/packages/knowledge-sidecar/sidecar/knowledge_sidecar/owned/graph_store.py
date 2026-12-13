"""GraphRAG store: entity/relation graph derived from chunks (SQLite sidecar).

Unlike :mod:`knowledge_sidecar.owned.kg` (the G2 triple graph that only draws a
picture), this store is shaped for **retrieval**: entities are merged by a
normalized key, every relation keeps the chunk it came from (so an answer can
quote the passage), and each chunk's extraction is cached by text digest so a
reindex never pays twice for the same text.

Tables live in the KB's own index DB (same file as ``kb_chunks``), which keeps
reads transactional with chunk updates and makes a KB export self-contained.

Ported in spirit from Octop 1.0.3b12 ``infra/knowledge/graph_store.py`` (MIT);
the schema is adapted to the per-KB ``kb_id`` column layout used here.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from typing import Any

GRAPH_SCHEMA = """
CREATE TABLE IF NOT EXISTS graph_entities (
  kb_id       TEXT NOT NULL,
  key         TEXT NOT NULL,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'other',
  description TEXT NOT NULL DEFAULT '',
  doc_ids     TEXT NOT NULL DEFAULT '[]',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (kb_id, key)
);

CREATE TABLE IF NOT EXISTS graph_relations (
  kb_id      TEXT NOT NULL,
  source_key TEXT NOT NULL,
  target_key TEXT NOT NULL,
  relation   TEXT NOT NULL,
  weight     REAL NOT NULL DEFAULT 1,
  doc_ids    TEXT NOT NULL DEFAULT '[]',
  chunk_ids  TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, source_key, target_key, relation)
);

CREATE INDEX IF NOT EXISTS idx_graph_relations_source
  ON graph_relations(kb_id, source_key);
CREATE INDEX IF NOT EXISTS idx_graph_relations_target
  ON graph_relations(kb_id, target_key);

CREATE TABLE IF NOT EXISTS graph_docs (
  kb_id       TEXT NOT NULL,
  doc_id      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  chunks_done INTEGER NOT NULL DEFAULT 0,
  error       TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (kb_id, doc_id)
);

CREATE TABLE IF NOT EXISTS graph_chunks (
  kb_id       TEXT NOT NULL,
  digest      TEXT NOT NULL,
  doc_id      TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (kb_id, digest)
);
"""

# Relation/entity names are user text; keep them bounded so a pathological
# chunk cannot bloat the graph.
MAX_NAME_CHARS = 80
MAX_DESCRIPTION_CHARS = 300


def ensure_graph_schema(conn: Any) -> None:
    """Create the graph tables if missing (idempotent, cheap)."""
    conn.executescript(GRAPH_SCHEMA)


def normalize_key(name: str) -> str:
    """Merge key for an entity name.

    Full-width → half-width, lowercase, collapse whitespace, strip wrapping
    punctuation. ``「ZCode」``, ``zcode`` and ``ZCode `` all collapse to one
    node — duplicate names were the main reason the old graph looked noisy.
    """
    text = unicodedata.normalize("NFKC", str(name or "")).strip().lower()
    text = text.strip("「」『』《》\"'`()（）[]【】,，.。:：;；!！?？")
    text = re.sub(r"\s+", " ", text)
    return text[:MAX_NAME_CHARS]


def chunk_digest(text: str) -> str:
    """Stable digest of chunk text; the extraction cache key."""
    normalized = re.sub(r"\s+", " ", str(text or "")).strip()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:32]


def cached_chunk_result(conn: Any, kb_id: str, digest: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT result_json FROM graph_chunks WHERE kb_id=? AND digest=?",
        (kb_id, digest),
    ).fetchone()
    if not row:
        return None
    try:
        data = json.loads(row["result_json"])
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _merge_unique(raw: str | None, values: list[str]) -> str:
    try:
        current = json.loads(raw or "[]")
    except Exception:
        current = []
    if not isinstance(current, list):
        current = []
    for value in values:
        if value and value not in current:
            current.append(value)
    return json.dumps(current, ensure_ascii=False)


def save_chunk_result(
    conn: Any,
    *,
    kb_id: str,
    doc_id: str,
    digest: str,
    entities: list[dict[str, Any]],
    relations: list[dict[str, Any]],
    chunk_id: str = "",
    now: str,
) -> dict[str, int]:
    """Persist one chunk's extraction and merge it into the graph.

    Merging is by normalized key: same entity seen in ten chunks stays one node
    with ten ``doc_ids`` entries, and repeated relations accumulate weight
    instead of producing parallel edges.
    """
    entities_added = 0
    relations_added = 0

    conn.execute(
        "INSERT OR REPLACE INTO graph_chunks(kb_id, digest, doc_id, result_json, created_at)"
        " VALUES (?,?,?,?,?)",
        (
            kb_id,
            digest,
            doc_id,
            json.dumps({"entities": entities, "relations": relations}, ensure_ascii=False),
            now,
        ),
    )

    for item in entities:
        name = str(item.get("name") or "").strip()[:MAX_NAME_CHARS]
        key = normalize_key(name)
        if not key:
            continue
        row = conn.execute(
            "SELECT type, description, doc_ids FROM graph_entities WHERE kb_id=? AND key=?",
            (kb_id, key),
        ).fetchone()
        if row is None:
            conn.execute(
                "INSERT INTO graph_entities(kb_id, key, name, type, description, doc_ids, updated_at)"
                " VALUES (?,?,?,?,?,?,?)",
                (
                    kb_id,
                    key,
                    name,
                    str(item.get("type") or "other"),
                    str(item.get("description") or "")[:MAX_DESCRIPTION_CHARS],
                    _merge_unique("[]", [doc_id]),
                    now,
                ),
            )
            entities_added += 1
            continue
        # Prefer the richer label: a typed/described sighting beats 'other'.
        next_type = str(row["type"] or "other")
        seen_type = str(item.get("type") or "other")
        if next_type == "other" and seen_type != "other":
            next_type = seen_type
        next_desc = str(row["description"] or "")
        seen_desc = str(item.get("description") or "")[:MAX_DESCRIPTION_CHARS]
        if len(seen_desc) > len(next_desc):
            next_desc = seen_desc
        conn.execute(
            "UPDATE graph_entities SET type=?, description=?, doc_ids=?, updated_at=?"
            " WHERE kb_id=? AND key=?",
            (next_type, next_desc, _merge_unique(row["doc_ids"], [doc_id]), now, kb_id, key),
        )

    for rel in relations:
        source_key = normalize_key(str(rel.get("source") or ""))
        target_key = normalize_key(str(rel.get("target") or ""))
        if not source_key or not target_key or source_key == target_key:
            continue
        relation = str(rel.get("relation") or "相关")[:MAX_NAME_CHARS]
        row = conn.execute(
            "SELECT weight, doc_ids, chunk_ids FROM graph_relations"
            " WHERE kb_id=? AND source_key=? AND target_key=? AND relation=?",
            (kb_id, source_key, target_key, relation),
        ).fetchone()
        chunk_ids = [chunk_id] if chunk_id else []
        if row is None:
            conn.execute(
                "INSERT INTO graph_relations(kb_id, source_key, target_key, relation, weight,"
                " doc_ids, chunk_ids, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (
                    kb_id,
                    source_key,
                    target_key,
                    relation,
                    float(rel.get("strength") or 1),
                    _merge_unique("[]", [doc_id]),
                    _merge_unique("[]", chunk_ids),
                    now,
                ),
            )
            relations_added += 1
            continue
        conn.execute(
            "UPDATE graph_relations SET weight=?, doc_ids=?, chunk_ids=?, updated_at=?"
            " WHERE kb_id=? AND source_key=? AND target_key=? AND relation=?",
            (
                float(row["weight"] or 1) + float(rel.get("strength") or 1),
                _merge_unique(row["doc_ids"], [doc_id]),
                _merge_unique(row["chunk_ids"], chunk_ids),
                now,
                kb_id,
                source_key,
                target_key,
                relation,
            ),
        )

    return {"entitiesAdded": entities_added, "relationsAdded": relations_added}


def set_doc_status(
    conn: Any,
    *,
    kb_id: str,
    doc_id: str,
    status: str,
    chunks_done: int = 0,
    error: str = "",
    now: str,
) -> None:
    conn.execute(
        "INSERT OR REPLACE INTO graph_docs(kb_id, doc_id, status, chunks_done, error, updated_at)"
        " VALUES (?,?,?,?,?,?)",
        (kb_id, doc_id, status, chunks_done, error[:500], now),
    )


def graph_view(conn: Any, kb_id: str, *, query: str = "", limit: int = 200) -> dict[str, Any]:
    """Nodes + edges for the graph canvas.

    ``query`` matches entity names by substring; matching nodes and their
    one-hop neighbours are returned so a search never yields a lone dot.
    """
    limit = max(1, min(int(limit or 200), 1000))
    needle = normalize_key(query)
    if needle:
        seeds = [
            r["key"]
            for r in conn.execute(
                "SELECT key FROM graph_entities WHERE kb_id=? AND key LIKE ? LIMIT ?",
                (kb_id, f"%{needle}%", limit),
            ).fetchall()
        ]
    else:
        seeds = [
            r["key"]
            for r in conn.execute(
                "SELECT key FROM graph_entities WHERE kb_id=? ORDER BY updated_at DESC LIMIT ?",
                (kb_id, limit),
            ).fetchall()
        ]

    keys: list[str] = list(seeds)
    if seeds:
        placeholders = ",".join("?" for _ in seeds)
        for r in conn.execute(
            f"SELECT target_key AS key FROM graph_relations WHERE kb_id=? AND source_key IN ({placeholders})"
            f" UNION SELECT source_key AS key FROM graph_relations WHERE kb_id=? AND target_key IN ({placeholders})",
            (kb_id, *seeds, kb_id, *seeds),
        ).fetchall():
            if r["key"] not in keys:
                keys.append(r["key"])
    keys = keys[:limit]

    nodes: list[dict[str, Any]] = []
    if keys:
        placeholders = ",".join("?" for _ in keys)
        for r in conn.execute(
            f"SELECT key, name, type, description FROM graph_entities"
            f" WHERE kb_id=? AND key IN ({placeholders})",
            (kb_id, *keys),
        ).fetchall():
            nodes.append(
                {
                    "id": r["key"],
                    "label": r["name"],
                    "type": r["type"] or "other",
                    "description": r["description"] or "",
                }
            )

    edges: list[dict[str, Any]] = []
    if keys:
        placeholders = ",".join("?" for _ in keys)
        for r in conn.execute(
            f"SELECT source_key, target_key, relation, weight FROM graph_relations"
            f" WHERE kb_id=? AND source_key IN ({placeholders}) AND target_key IN ({placeholders})"
            f" ORDER BY weight DESC LIMIT ?",
            (kb_id, *keys, *keys, limit * 4),
        ).fetchall():
            edges.append(
                {
                    "source": r["source_key"],
                    "target": r["target_key"],
                    "label": r["relation"],
                    "weight": float(r["weight"] or 1),
                }
            )

    return {"nodes": nodes, "edges": edges}


def entity_view(conn: Any, kb_id: str, key: str, *, max_relations: int = 50) -> dict[str, Any] | None:
    """One entity with its relations and the passages they came from."""
    normalized = normalize_key(key)
    row = conn.execute(
        "SELECT key, name, type, description, doc_ids FROM graph_entities WHERE kb_id=? AND key=?",
        (kb_id, normalized),
    ).fetchone()
    if row is None:
        return None
    relations = [
        {
            "source": r["source_key"],
            "target": r["target_key"],
            "relation": r["relation"],
            "weight": float(r["weight"] or 1),
        }
        for r in conn.execute(
            "SELECT source_key, target_key, relation, weight FROM graph_relations"
            " WHERE kb_id=? AND (source_key=? OR target_key=?) ORDER BY weight DESC LIMIT ?",
            (kb_id, normalized, normalized, max(1, int(max_relations))),
        ).fetchall()
    ]
    chunk_ids: list[str] = []
    for r in conn.execute(
        "SELECT chunk_ids FROM graph_relations WHERE kb_id=? AND (source_key=? OR target_key=?)",
        (kb_id, normalized, normalized),
    ).fetchall():
        try:
            for cid in json.loads(r["chunk_ids"] or "[]"):
                if cid and cid not in chunk_ids:
                    chunk_ids.append(cid)
        except Exception:
            continue

    passages: list[dict[str, Any]] = []
    if chunk_ids:
        placeholders = ",".join("?" for _ in chunk_ids[:10])
        for r in conn.execute(
            f"SELECT id, doc_id, ordinal, content FROM kb_chunks WHERE id IN ({placeholders})",
            tuple(chunk_ids[:10]),
        ).fetchall():
            passages.append(
                {
                    "chunkId": r["id"],
                    "docId": r["doc_id"],
                    "ordinal": r["ordinal"],
                    "text": str(r["content"] or "")[:600],
                }
            )

    return {
        "key": row["key"],
        "name": row["name"],
        "type": row["type"] or "other",
        "description": row["description"] or "",
        "docIds": json.loads(row["doc_ids"] or "[]"),
        "relations": relations,
        "passages": passages,
    }


def graph_stats(conn: Any, kb_id: str) -> dict[str, int]:
    def _count(sql: str) -> int:
        row = conn.execute(sql, (kb_id,)).fetchone()
        return int(row[0] or 0) if row else 0

    pending = _count("SELECT COUNT(*) FROM graph_docs WHERE kb_id=? AND status IN ('pending','processing')")
    return {
        "entities": _count("SELECT COUNT(*) FROM graph_entities WHERE kb_id=?"),
        "relations": _count("SELECT COUNT(*) FROM graph_relations WHERE kb_id=?"),
        "documents": _count("SELECT COUNT(*) FROM graph_docs WHERE kb_id=?"),
        "documentsReady": _count("SELECT COUNT(*) FROM graph_docs WHERE kb_id=? AND status='ready'"),
        "documentsPending": pending,
        "cachedChunks": _count("SELECT COUNT(*) FROM graph_chunks WHERE kb_id=?"),
    }


def clear_kb_graph(conn: Any, kb_id: str) -> None:
    """整库重建前清空这张图的全部派生数据。

    抽取结果**只增不删**（:func:`save_chunk_result` 只做合并），换抽取器后
    旧结果（启发式切出来的「旨在为」「它以自然语言」这类碎片）会一直挂在
    图上，新结果只能叠在上面。整库重建必须先清空，否则「类型全是 concept」
    的老节点永远清不掉。
    """
    for table in ("graph_relations", "graph_entities", "graph_docs", "graph_chunks"):
        conn.execute(f"DELETE FROM {table} WHERE kb_id=?", (kb_id,))


def clear_document(conn: Any, kb_id: str, doc_id: str) -> None:
    """Drop a document's contribution to the graph.

    Relations are only deleted when this document was their sole evidence;
    otherwise the ``doc_id`` is removed from the evidence list so a shared fact
    survives the deletion of one source (Octop did the same via read-time merge).
    """
    rows = conn.execute(
        "SELECT source_key, target_key, relation, doc_ids FROM graph_relations WHERE kb_id=?",
        (kb_id,),
    ).fetchall()
    for r in rows:
        try:
            doc_ids = json.loads(r["doc_ids"] or "[]")
        except Exception:
            doc_ids = []
        if doc_id not in doc_ids:
            continue
        remaining = [d for d in doc_ids if d != doc_id]
        if remaining:
            conn.execute(
                "UPDATE graph_relations SET doc_ids=? WHERE kb_id=? AND source_key=? AND target_key=? AND relation=?",
                (json.dumps(remaining, ensure_ascii=False), kb_id, r["source_key"], r["target_key"], r["relation"]),
            )
        else:
            conn.execute(
                "DELETE FROM graph_relations WHERE kb_id=? AND source_key=? AND target_key=? AND relation=?",
                (kb_id, r["source_key"], r["target_key"], r["relation"]),
            )
    conn.execute("DELETE FROM graph_docs WHERE kb_id=? AND doc_id=?", (kb_id, doc_id))
    conn.execute("DELETE FROM graph_chunks WHERE kb_id=? AND doc_id=?", (kb_id, doc_id))

    for r in conn.execute("SELECT key, doc_ids FROM graph_entities WHERE kb_id=?", (kb_id,)).fetchall():
        try:
            doc_ids = json.loads(r["doc_ids"] or "[]")
        except Exception:
            doc_ids = []
        if doc_id not in doc_ids:
            continue
        remaining = [d for d in doc_ids if d != doc_id]
        if remaining:
            conn.execute(
                "UPDATE graph_entities SET doc_ids=? WHERE kb_id=? AND key=?",
                (json.dumps(remaining, ensure_ascii=False), kb_id, r["key"]),
            )
        else:
            conn.execute("DELETE FROM graph_entities WHERE kb_id=? AND key=?", (kb_id, r["key"]))
