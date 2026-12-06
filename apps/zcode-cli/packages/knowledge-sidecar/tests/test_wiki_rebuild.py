from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import wiki_pipeline  # noqa: E402


class WikiRebuildTests(unittest.TestCase):
    """回归：wiki 重建必须入队 wiki_ingest，且增量/强制两种 payload 正确。"""

    def test_enqueue_defaults_to_force(self) -> None:
        with mock.patch.object(
            wiki_pipeline.jobs, "enqueue", return_value={"id": "job_x"}
        ) as enqueue:
            wiki_pipeline.enqueue_wiki_rebuild("kb_1")
        kwargs = enqueue.call_args.kwargs
        self.assertEqual(kwargs["type"], "wiki_ingest")
        self.assertEqual(kwargs["payload"], {"force": True})

    def test_enqueue_incremental_skips_unchanged(self) -> None:
        with mock.patch.object(
            wiki_pipeline.jobs, "enqueue", return_value={"id": "job_x"}
        ) as enqueue:
            wiki_pipeline.enqueue_wiki_rebuild("kb_1", force=False)
        self.assertEqual(enqueue.call_args.kwargs["payload"], {"force": False})

    def test_meaningful_concept_filters_noise(self) -> None:
        self.assertFalse(wiki_pipeline._is_meaningful_concept("一、是什么"))
        self.assertFalse(wiki_pipeline._is_meaningful_concept("1. 目录"))
        self.assertTrue(wiki_pipeline._is_meaningful_concept("增量索引"))


if __name__ == "__main__":
    unittest.main()
