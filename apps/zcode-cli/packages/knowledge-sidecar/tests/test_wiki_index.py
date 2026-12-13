from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import wiki_index  # noqa: E402
from knowledge_sidecar.owned import kb_conn  # noqa: E402
from knowledge_sidecar.owned.kb_conn import db_for_dir  # noqa: E402
from knowledge_sidecar.owned import retrieve  # noqa: E402
from knowledge_sidecar.owned.retrieve import boost_wiki_hits  # noqa: E402

_PAGE = {
    "id": "wpg_1",
    "slug": "concept/变压器",
    "title": "变压器",
    "pageType": "concept",
    "summary": "变压器是换流站的核心设备。",
    "bodyMd": (
        "# 变压器\n\n"
        "变压器用于电压变换，是换流站的核心设备。\n\n"
        "## 巡检要求\n\n"
        "每季度检查油色谱与套管状态，异常时立即停运检查。\n"
    ),
}


class WikiIndexTests(unittest.TestCase):
    """Wiki 页必须落成可检索的合成文档 + chunk（Phase 1 回归）。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        # Windows 上缓存的 sqlite 连接会锁住 index.db，先关连接再删临时目录。
        self.addCleanup(kb_conn.reset_for_tests)

    def _conn(self):
        return db_for_dir(self._tmp.name)

    def test_index_page_creates_searchable_synthetic_doc(self) -> None:
        with self._conn() as conn:
            ids = wiki_index.index_page_in_db(conn, kb_id="kb_1", page=_PAGE)
        self.assertTrue(ids, "页面至少要产出一个 chunk")

        with self._conn() as conn:
            doc = conn.execute(
                "SELECT * FROM kb_documents WHERE id=?", (wiki_index.wiki_doc_id("wpg_1"),)
            ).fetchone()
            self.assertIsNotNone(doc)
            self.assertEqual(doc["source_type"], "wiki")
            self.assertEqual(doc["parse_status"], "completed")
            self.assertEqual(doc["title"], "变压器")

            chunks = conn.execute(
                "SELECT id, chunk_kind, enabled, content FROM kb_chunks WHERE doc_id=?",
                (doc["id"],),
            ).fetchall()
            self.assertEqual(len(chunks), len(ids))
            self.assertTrue(all(c["chunk_kind"] == "wiki_page" and c["enabled"] == 1 for c in chunks))
            self.assertTrue(any("油色谱" in c["content"] for c in chunks))

            fts = conn.execute(
                "SELECT COUNT(*) FROM kb_chunks_fts WHERE doc_id=?", (doc["id"],)
            ).fetchone()[0]
            self.assertEqual(fts, len(ids), "每个 chunk 都要进 FTS，否则关键词检索命中不到")

    def test_reindex_is_idempotent(self) -> None:
        with self._conn() as conn:
            wiki_index.index_page_in_db(conn, kb_id="kb_1", page=_PAGE)
        with self._conn() as conn:
            first = conn.execute("SELECT COUNT(*) FROM kb_chunks").fetchone()[0]
        with self._conn() as conn:
            wiki_index.index_page_in_db(conn, kb_id="kb_1", page=_PAGE)
        with self._conn() as conn:
            second = conn.execute("SELECT COUNT(*) FROM kb_chunks").fetchone()[0]
            docs = conn.execute("SELECT COUNT(*) FROM kb_documents").fetchone()[0]
        self.assertEqual(first, second, "重复索引不能堆叠 chunk")
        self.assertEqual(docs, 1, "一页只对应一篇合成文档")

    def test_wiki_page_is_retrievable(self) -> None:
        """端到端：索引后关键词检索能命中，enrich 带上 wikiPageId。"""
        with self._conn() as conn:
            wiki_index.index_page_in_db(conn, kb_id="kb_1", page=_PAGE)
        with mock.patch.object(kb_conn, "_lookup_storage_dir", return_value=self._tmp.name):
            hits = retrieve.search_keyword("kb_1", "油色谱", top_k=5)
            self.assertTrue(hits, "Wiki 页应当能被关键词检索命中")
            self.assertTrue(any(str(h["doc_id"]).startswith("wikidoc_") for h in hits))
            items = retrieve.enrich_hits(hits)
        wiki_items = [i for i in items if i.get("wikiPageId")]
        self.assertTrue(wiki_items, "命中要能反查到对应的 Wiki 页面")
        self.assertEqual(wiki_items[0]["wikiPageId"], "wpg_1")
        self.assertEqual(wiki_items[0]["sourceType"], "wiki")
        self.assertEqual(wiki_items[0]["wikiSlug"], "concept/变压器", "前端要靠 slug 直接打开页面")

    def test_boost_puts_wiki_hits_first(self) -> None:
        hits = [
            {"chunk_id": "c1", "doc_id": "doc_1", "rrf_score": 0.9},
            {"chunk_id": "c2", "doc_id": wiki_index.wiki_doc_id("wpg_1"), "rrf_score": 0.8},
        ]
        boosted = boost_wiki_hits(hits)
        self.assertEqual(boosted, 1)
        self.assertEqual(hits[0]["chunk_id"], "c2")
        self.assertAlmostEqual(hits[0]["rrf_score"], 0.8 * 1.3)
        self.assertTrue(hits[0].get("wiki_boosted"))

    def test_boost_handles_keyword_only_hits(self) -> None:
        """mode=keyword 的命中只有 score、没有 rrf_score，也要能加权排序。"""
        hits = [
            {"chunk_id": "c1", "doc_id": "doc_1", "score": 1.4},
            {"chunk_id": "c2", "doc_id": wiki_index.wiki_doc_id("wpg_1"), "score": 1.1},
        ]
        boosted = boost_wiki_hits(hits)
        self.assertEqual(boosted, 1)
        self.assertEqual(hits[0]["chunk_id"], "c2")
        self.assertAlmostEqual(hits[0]["rrf_score"], 1.1 * 1.3)
        self.assertAlmostEqual(hits[0]["score"], 1.1 * 1.3)


if __name__ == "__main__":
    unittest.main()
