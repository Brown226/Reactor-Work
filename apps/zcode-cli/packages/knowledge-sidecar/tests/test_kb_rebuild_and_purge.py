from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import kb_conn, kg, settings  # noqa: E402
from knowledge_sidecar.owned import service as svc  # noqa: E402
from knowledge_sidecar.owned.kb_conn import db_for_kb  # noqa: E402


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(kb_conn.reset_for_tests)
        # settings 存在 evoflow 兼容层里，先指定数据根，否则读写会直接抛错。
        from knowledge_sidecar.evoflow.config import paths as evoflow_paths

        evoflow_paths.set_base_dir(Path(self._tmp.name))
        patcher = mock.patch.object(
            kb_conn, "_lookup_storage_dir", return_value=self._tmp.name
        )
        patcher.start()
        self.addCleanup(patcher.stop)


class KgPurgeTests(_Base):
    """删文档后必须摘掉图谱里的证据，否则统计虚高、按实体取证据为空。"""

    def _node(self, kb_id: str, name: str, chunk_ids: list[str]) -> dict:
        with db_for_kb(kb_id) as conn:
            now = "2026-12-13T00:00:00Z"
            conn.execute(
                """
                INSERT INTO kg_nodes(id, kb_id, name, attrs_json, chunk_ids_json, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?)
                """,
                (f"kgn_{name}", kb_id, name, "[]", __import__("json").dumps(chunk_ids), now, now),
            )
        return {"id": f"kgn_{name}"}

    def test_shared_node_keeps_other_chunks(self) -> None:
        self._node("kb_1", "变压器", ["c1", "c2"])
        res = kg.purge_document_chunks("kb_1", ["c1"])
        self.assertEqual(res["nodes"], 0, "还有别的证据，节点不能删")
        nodes = kg.list_nodes("kb_1")
        self.assertEqual(nodes[0]["chunkIds"], ["c2"])

    def test_node_without_evidence_is_removed_with_edges(self) -> None:
        self._node("kb_1", "变压器", ["c1"])
        self._node("kb_1", "油温", ["c1"])
        with db_for_kb("kb_1") as conn:
            conn.execute(
                """
                INSERT INTO kg_edges(id, kb_id, src_node_id, dst_node_id, rel_type, created_at)
                VALUES (?,?,?,?,?,?)
                """,
                ("kge_1", "kb_1", "kgn_变压器", "kgn_油温", "相关", "2026-12-13T00:00:00Z"),
            )
        res = kg.purge_document_chunks("kb_1", ["c1"])
        self.assertEqual(res["nodes"], 2)
        self.assertGreaterEqual(res["edges"], 1)
        self.assertEqual(kg.stats("kb_1"), {"nodeCount": 0, "edgeCount": 0})


class FtsRebuildTests(_Base):
    """切词方案变更后重建关键词索引：幂等、按当前方案重写。"""

    def _seed_chunk(self, kb_id: str, chunk_id: str, doc_id: str, text: str) -> None:
        with db_for_kb(kb_id) as conn:
            now = "2026-12-13T00:00:00Z"
            conn.execute(
                """
                INSERT INTO kb_documents(id, kb_id, title, file_name, parse_status, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?)
                """,
                (doc_id, kb_id, "规程", "a.md", "completed", now, now),
            )
            conn.execute(
                """
                INSERT INTO kb_chunks(id, kb_id, doc_id, ordinal, content, enabled, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?)
                """,
                (chunk_id, kb_id, doc_id, 0, text, 1, now, now),
            )
            conn.execute("DELETE FROM kb_chunks_fts WHERE chunk_id=?", (chunk_id,))

    def test_rebuild_rewrites_fts_with_current_tokenizer(self) -> None:
        self._seed_chunk("kb_1", "kchk_1", "doc_1", "变压器油温过高应停运检查")
        n = svc.rebuild_fts("kb_1")
        self.assertEqual(n, 1)
        with db_for_kb("kb_1") as conn:
            row = conn.execute(
                "SELECT content FROM kb_chunks_fts WHERE chunk_id=?", ("kchk_1",)
            ).fetchone()
        self.assertIsNotNone(row)
        # 写入侧必须与查询侧用同一套切词：bigram 兜底时能看到两字片段。
        from knowledge_sidecar import tokenize

        if not tokenize.jieba_available():
            self.assertIn("变压", row["content"])

    def test_signature_roundtrip_and_change_detection(self) -> None:
        from knowledge_sidecar import tokenize

        sig = tokenize.tokenizer_signature()
        settings.set_fts_tokenizer_signature("")
        self.assertEqual(settings.get_fts_tokenizer_signature(), "")
        settings.set_fts_tokenizer_signature(sig)
        self.assertEqual(settings.get_fts_tokenizer_signature(), sig)


class ChunkDefaultTests(_Base):
    """全局分块参数必须能复位成「跟随模型」，且 0 是合法重叠值。"""

    def test_zero_is_a_real_value_not_falsy_default(self) -> None:
        settings.set_default_chunk_size(800)
        settings.set_default_chunk_overlap(120)
        self.assertEqual(settings.set_default_chunk_overlap(0), 0)
        self.assertEqual(settings.get_default_chunk_overlap(), 0)

    def test_reset_to_follow_model_keeps_existing_bases(self) -> None:
        settings.set_default_chunk_size(800)
        settings.set_default_chunk_overlap(120)
        from knowledge_sidecar.owned import owned_api

        with mock.patch.object(svc, "apply_chunk_defaults_to_all") as applied:
            owned_api._set_settings(
                {"defaultChunkSize": None, "defaultChunkOverlap": None}
            )
        self.assertEqual(settings.get_default_chunk_size(), 0)
        self.assertEqual(settings.get_default_chunk_overlap(), 0)
        applied.assert_not_called()

    def test_size_only_triggers_full_base_update(self) -> None:
        from knowledge_sidecar.owned import owned_api

        with mock.patch.object(svc, "apply_chunk_defaults_to_all", return_value=3) as applied:
            owned_api._set_settings({"defaultChunkSize": 900, "defaultChunkOverlap": 0})
        applied.assert_called_once()
        _, kwargs = applied.call_args
        self.assertEqual(kwargs["chunk_size"], 900)
        self.assertEqual(kwargs["chunk_overlap"], 0)


class WikiVersionNoiseTests(_Base):
    """重建不该产生空版本；热门概念正文要有上限。"""

    def _write(self, body: str) -> dict:
        from knowledge_sidecar.owned import wiki

        return wiki.upsert_page(
            kb_id="kb_1",
            slug="concept/变压器",
            title="变压器",
            page_type="concept",
            body_md=body,
        )

    def test_identical_rebuild_does_not_bump_version(self) -> None:
        body = "# 变压器\n\n正文\n"
        first = self._write(body)
        second = self._write(body)
        self.assertEqual(first["version"], 1)
        self.assertEqual(second["version"], 1, "内容没变就不该产生新版本")
        from knowledge_sidecar.owned import wiki

        self.assertEqual(wiki.list_revisions("kb_1", "concept/变压器"), [])

    def test_changed_body_still_creates_revision(self) -> None:
        self._write("# 变压器\n\nv1\n")
        second = self._write("# 变压器\n\nv2\n")
        self.assertEqual(second["version"], 2)
        from knowledge_sidecar.owned import wiki

        self.assertEqual(len(wiki.list_revisions("kb_1", "concept/变压器")), 1)

    def test_concept_body_is_capped(self) -> None:
        from knowledge_sidecar.owned import wiki

        wiki.merge_concept_from_doc(
            kb_id="kb_1",
            title="热门概念",
            doc_id="doc_1",
            doc_title="规程 1",
            snippet="第一段 " + "证据 " * 600,
        )
        for i in range(2, 12):
            wiki.merge_concept_from_doc(
                kb_id="kb_1",
                title="热门概念",
                doc_id=f"doc_{i}",
                doc_title=f"规程 {i}",
                snippet=f"第 {i} 段 " + "证据 " * 600,
            )
        page = wiki.get_page("kb_1", "concept/热门概念")
        self.assertLessEqual(len(page["bodyMd"]), wiki.MAX_CONCEPT_BODY_CHARS + 200)
        self.assertIn("折叠", page["bodyMd"], "截断要在正文里说明，不能静默丢来源")


if __name__ == "__main__":
    unittest.main()
