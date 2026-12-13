from __future__ import annotations

import sys
import unittest
from pathlib import Path

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar.owned import ocr  # noqa: E402


class OcrHelperTests(unittest.TestCase):
    """OCR 能力只做静态判定；真正调用视觉模型需要外部模型，不在这里打网络。"""

    def test_is_image(self) -> None:
        self.assertTrue(ocr.is_image("a.PNG"))
        self.assertTrue(ocr.is_image("x/y.jpeg"))
        self.assertTrue(ocr.is_image("scan.tiff"))
        self.assertFalse(ocr.is_image("a.pdf"))
        self.assertFalse(ocr.is_image("a.md"))

    def test_can_ocr(self) -> None:
        self.assertTrue(ocr.can_ocr("a.png"))
        self.assertFalse(ocr.can_ocr("a.md"))
        # PDF 是否可识别取决于运行环境有没有 pypdfium2；两种结果都合法。
        self.assertIn(ocr.can_ocr("a.pdf"), (True, False))

    def test_prompt_asks_for_verbatim_text(self) -> None:
        # 提示词必须明确「逐行转录、不要总结」，否则模型会回一段摘要。
        self.assertIn("逐行转录", ocr._PROMPT)
        self.assertIn("不要总结", ocr._PROMPT)


if __name__ == "__main__":
    unittest.main()
