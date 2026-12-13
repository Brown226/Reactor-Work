from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import kb_conn, wiki  # noqa: E402


class ConceptMergeTests(unittest.TestCase):
    """M2：概念页跨文档聚合 + 标题归一化去重。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(kb_conn.reset_for_tests)
        patcher = mock.patch.object(kb_conn, "_lookup_storage_dir", return_value=self._tmp.name)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _merge(self, doc_id: str, doc_title: str, title: str = "变压器", snippet: str = "") -> dict:
        return wiki.merge_concept_from_doc(
            kb_id="kb_1",
            title=title,
            doc_id=doc_id,
            doc_title=doc_title,
            snippet=snippet or f"{doc_title}里关于{title}的说明。",
        )

    def test_normalize_concept_title(self) -> None:
        self.assertEqual(wiki.normalize_concept_title("一、变压器"), "变压器")
        self.assertEqual(wiki.normalize_concept_title("1.2 变压器巡检："), "变压器巡检")
        self.assertEqual(wiki.normalize_concept_title("（3）套管"), "套管")
        self.assertEqual(wiki.normalize_concept_title("  变压器  "), "变压器")

    def test_same_concept_different_numbering_shares_slug(self) -> None:
        self.assertEqual(wiki.concept_slug("一、变压器"), wiki.concept_slug("变压器"))
        self.assertEqual(wiki.concept_slug("1. 变压器巡检"), wiki.concept_slug("变压器巡检"))

    def test_two_docs_merge_into_one_page(self) -> None:
        self._merge("doc_1", "运行规程", snippet="运行规程要求每季度检查油色谱。")
        self._merge("doc_2", "检修规程", snippet="检修规程要求大修时更换套管。")

        page = wiki.get_page("kb_1", wiki.concept_slug("变压器"))
        self.assertIsNotNone(page)
        body = page["bodyMd"]
        self.assertIn("## 来自《运行规程》", body)
        self.assertIn("## 来自《检修规程》", body)
        self.assertEqual(len(page["sourceRefs"]), 2, "两个来源都要保留，不能后写覆盖")
        self.assertEqual(len(wiki.list_pages("kb_1", page_type="concept")), 1)

    def test_same_doc_twice_is_idempotent(self) -> None:
        self._merge("doc_1", "运行规程")
        self._merge("doc_1", "运行规程")
        page = wiki.get_page("kb_1", wiki.concept_slug("变压器"))
        self.assertEqual(page["bodyMd"].count("## 来自《运行规程》"), 1)
        self.assertEqual(len(page["sourceRefs"]), 1)

    def test_legacy_duplicate_pages_are_merged(self) -> None:
        wiki.upsert_page(
            kb_id="kb_1",
            slug="concept/一-变压器",
            title="一、变压器",
            page_type="concept",
            body_md="# 一、变压器\n\n旧页面 A。\n",
            source_refs=["doc_1|运行规程"],
        )
        wiki.upsert_page(
            kb_id="kb_1",
            slug="concept/变压器",
            title="变压器",
            page_type="concept",
            body_md="# 变压器\n\n旧页面 B。\n",
            source_refs=["doc_2|检修规程"],
        )
        merged = wiki.merge_duplicate_concepts("kb_1")
        self.assertEqual(merged, 1)
        pages = wiki.list_pages("kb_1", page_type="concept")
        self.assertEqual(len(pages), 1, "同名概念只能留一页")
        self.assertEqual(len(pages[0]["sourceRefs"]), 2)
        self.assertIn("旧页面", pages[0]["bodyMd"])


if __name__ == "__main__":
    unittest.main()
