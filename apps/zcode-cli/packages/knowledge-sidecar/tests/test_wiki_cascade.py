from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import kb_conn, wiki  # noqa: E402
from knowledge_sidecar import tokenize  # noqa: E402


class TokenizeFallbackTests(unittest.TestCase):
    """没有 jieba 时用中文二元组兜底，中文关键词仍然可召回。"""

    def test_bigram_fallback(self) -> None:
        with mock.patch.object(tokenize, "_jieba_ready", False):
            text = tokenize.tokenize("材料复验不合格")
        self.assertIn("材料", text)
        self.assertIn("复验", text)
        self.assertIn("合格", text)

    def test_ascii_kept_whole(self) -> None:
        with mock.patch.object(tokenize, "_jieba_ready", False):
            text = tokenize.tokenize("RAG 检索")
        self.assertIn("RAG", text)
        self.assertIn("检索", text)

    def test_query_and_index_use_same_tokens(self) -> None:
        with mock.patch.object(tokenize, "_jieba_ready", False):
            indexed = tokenize.tokenize("变压器油温过高")
            query = tokenize.query_tokens("变压器油温")
        # 查询 token 必须能在写入 token 里找到，否则 FTS 永远命中不了。
        self.assertTrue(set(query).issubset(set(indexed.split())))


class WikiCascadeTests(unittest.TestCase):
    """文档删除后的 Wiki 级联，以及概念页手工合并。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(kb_conn.reset_for_tests)
        patcher = mock.patch.object(
            kb_conn, "_lookup_storage_dir", return_value=self._tmp.name
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _summary(self, doc_id: str, title: str) -> dict:
        return wiki.upsert_page(
            kb_id="kb_1",
            slug=f"summary/{doc_id}",
            title=title,
            page_type="summary",
            body_md=f"# {title}\n\n摘要正文\n",
        )

    def _concept_with(self, doc_id: str, title: str) -> dict:
        return wiki.merge_concept_from_doc(
            kb_id="kb_1",
            title="变压器",
            doc_id=doc_id,
            doc_title=title,
            snippet=f"{title} 里关于变压器的一段",
        )

    def test_delete_doc_removes_summary_page(self) -> None:
        self._summary("doc_1", "规程 A")
        result = wiki.purge_source_doc("kb_1", "doc_1")
        self.assertEqual(result["removed"], 1)
        self.assertIsNone(wiki.get_page("kb_1", "summary/doc_1"))

    def test_delete_doc_keeps_concept_with_other_sources(self) -> None:
        self._concept_with("doc_1", "规程 A")
        page = self._concept_with("doc_2", "规程 B")
        self.assertEqual(len(page["sourceRefs"]), 2)
        result = wiki.purge_source_doc("kb_1", "doc_1")
        self.assertEqual(result["edited"], 1)
        page = wiki.get_page("kb_1", "concept/变压器")
        self.assertIsNotNone(page)
        self.assertNotIn("规程 A", page["bodyMd"])
        self.assertIn("规程 B", page["bodyMd"])
        self.assertEqual(page["sourceRefs"], ["doc_2|规程 B"])

    def test_delete_last_source_removes_concept(self) -> None:
        self._concept_with("doc_1", "规程 A")
        result = wiki.purge_source_doc("kb_1", "doc_1")
        self.assertEqual(result["removed"], 1)
        self.assertIsNone(wiki.get_page("kb_1", "concept/变压器"))

    def test_manual_merge_concepts(self) -> None:
        wiki.upsert_page(
            kb_id="kb_1",
            slug="concept/RAG",
            title="RAG",
            page_type="concept",
            body_md="# RAG\n\n检索增强生成。\n",
            source_refs=["doc_1|A"],
        )
        wiki.upsert_page(
            kb_id="kb_1",
            slug="concept/检索增强生成",
            title="检索增强生成",
            page_type="concept",
            body_md="# 检索增强生成\n\n先检索再生成。\n",
            source_refs=["doc_2|B"],
        )
        result = wiki.merge_concept_pages(
            "kb_1", "concept/RAG", ["concept/检索增强生成"]
        )
        self.assertEqual(result["merged"], 1)
        page = wiki.get_page("kb_1", "concept/RAG")
        self.assertIn("先检索再生成", page["bodyMd"])
        self.assertIn("doc_2|B", page["sourceRefs"])
        self.assertIsNone(wiki.get_page("kb_1", "concept/检索增强生成"))


if __name__ == "__main__":
    unittest.main()
