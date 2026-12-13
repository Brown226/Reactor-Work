from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import kb_conn, wiki  # noqa: E402


class WikiRevisionTests(unittest.TestCase):
    """M3：版本历史列表 / 取单版本 / 回滚 / 保留上限。"""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(kb_conn.reset_for_tests)
        patcher = mock.patch.object(kb_conn, "_lookup_storage_dir", return_value=self._tmp.name)
        patcher.start()
        self.addCleanup(patcher.stop)
        self._create("v1 正文")

    def _create(self, body: str, *, slug: str = "concept/变压器") -> dict:
        return wiki.upsert_page(
            kb_id="kb_1",
            slug=slug,
            title="变压器",
            page_type="concept",
            body_md=f"# 变压器\n\n{body}\n",
            summary=body,
        )

    def _update(self, body: str, *, slug: str = "concept/变压器") -> dict:
        return wiki.upsert_page(
            kb_id="kb_1",
            slug=slug,
            title="变压器",
            page_type="concept",
            body_md=f"# 变压器\n\n{body}\n",
            summary=body,
        )

    def test_update_creates_revision_of_previous_version(self) -> None:
        old = self._update("v2 正文")
        self.assertEqual(old["version"], 2)
        revs = wiki.list_revisions("kb_1", "concept/变压器")
        self.assertEqual([r["version"] for r in revs], [1])
        self.assertIn("v1 正文", revs[0]["preview"])
        self.assertEqual(revs[0]["editSource"], "pipeline")

    def test_get_revision_returns_full_body(self) -> None:
        self._update("v2 正文")
        rev = wiki.get_revision("kb_1", "concept/变压器", 1)
        self.assertIsNotNone(rev)
        self.assertIn("v1 正文", rev["bodyMd"])
        self.assertEqual(rev["title"], "变压器")
        self.assertIsNone(wiki.get_revision("kb_1", "concept/变压器", 99))

    def test_revert_restores_body_and_creates_new_version(self) -> None:
        self._update("v2 正文")
        page = wiki.revert_to_version("kb_1", "concept/变压器", 1)
        self.assertEqual(page["version"], 3, "回滚本身也是一次新版本")
        self.assertIn("v1 正文", page["bodyMd"])
        self.assertEqual(page["lastEditSource"], "revert")

        revs = wiki.list_revisions("kb_1", "concept/变压器")
        self.assertEqual([r["version"] for r in revs], [2, 1], "被回滚掉的 v2 也要留在历史里")
        self.assertIn("v2 正文", wiki.get_revision("kb_1", "concept/变压器", 2)["bodyMd"])

    def test_revisions_are_pruned_to_limit(self) -> None:
        with mock.patch.object(wiki, "WIKI_REVISION_KEEP", 3):
            for i in range(2, 8):
                self._update(f"v{i} 正文")
        revs = wiki.list_revisions("kb_1", "concept/变压器", limit=50)
        self.assertEqual(len(revs), 3, "超过保留上限的旧版本要清掉")
        self.assertEqual([r["version"] for r in revs], [6, 5, 4])

    def test_revert_unknown_version_raises(self) -> None:
        with self.assertRaises(ValueError):
            wiki.revert_to_version("kb_1", "concept/变压器", 42)


if __name__ == "__main__":
    unittest.main()
