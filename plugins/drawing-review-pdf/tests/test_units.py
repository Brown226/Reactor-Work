"""内核单元测试：归一匹配、图幅识别、行校验、报告、盖章与边界样本。

运行:
    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from drw import __version__  # noqa: E402
from drw.excel_io import NUMERIC_FIELDS, row_issues  # noqa: E402
from drw.profile import load  # noqa: E402
from drw.report import write_report  # noqa: E402
from drw.sheet_size import (  # noqa: E402
    SheetDetectError,
    classify,
    detect,
    nearest,
)
from drw.stamp import stamp_pdf  # noqa: E402
from drw.textutil import (  # noqa: E402
    fold,
    key,
    match_pdf,
    sheet_code,
    token_boundary,
    token_substring,
)

PROFILE = load(str(ROOT / "profiles" / "cnpe-5ne.json"))


class TextUtilTest(unittest.TestCase):
    def test_nfkc_and_key(self) -> None:
        self.assertEqual(fold("Ａ０（１）"), "a0(1)")
        self.assertEqual(key(" Ａ０ （１） "), "a0(1)")
        self.assertEqual(key("PC5NE（18185）SD"), "pc5ne(18185)sd")

    def test_token_boundary_blocks_longer_number(self) -> None:
        self.assertTrue(token_boundary("PC5NE... (18185NE5YKS01-001).pdf", "18185NE5YKS01-001"))
        self.assertFalse(token_boundary("PC5NE... (18185NE5YKS01-0010).pdf", "18185NE5YKS01-001"))
        self.assertFalse(token_substring("PC5NE... (18185NE5YKS01-0010).pdf", "18185NE5YKS01-001"))

    def test_match_priority(self) -> None:
        exact = Path("PC5NE521101B25B43SDBCFC (18185NE5YKS01-001).pdf")
        other = Path("PC5NE521110B25B43SDBCFC (18185NE5YKS01-010).pdf")
        result = match_pdf([other, exact], exact.name, "18185NE5YKS01-001")
        self.assertEqual(result["mode"], "exact")
        self.assertEqual(result["path"], exact)

    def test_fullwidth_parentheses(self) -> None:
        path = Path("PC5NE521101B25B43SDBCFC（18185NE5YKS01-001）.pdf")
        result = match_pdf([path], "PC5NE521101B25B43SDBCFC (18185NE5YKS01-001).pdf", "")
        self.assertEqual(result["mode"], "exact")

    def test_ambiguous(self) -> None:
        a = Path("a") / "PC5NE521101B25B43SDBCFC (18185NE5YKS01-001).pdf"
        b = Path("b") / "PC5NE521101B25B43SDBCFC (18185NE5YKS01-001).pdf"
        result = match_pdf([a, b], a.name, "18185NE5YKS01-001")
        self.assertIn("ambiguous", result["mode"])
        self.assertEqual(len(result["candidates"]), 2)

    def test_sheet_code_aliases(self) -> None:
        self.assertEqual(sheet_code("A0加长1/4", PROFILE), "A0+1/4")
        self.assertEqual(sheet_code("a0＋1／4", PROFILE), "A0+1/4")
        self.assertEqual(sheet_code(" A0 ", PROFILE), "A0")


class SheetSizeTest(unittest.TestCase):
    def test_standard_sizes_with_margin(self) -> None:
        info = classify(1219.9, 872.1, PROFILE)
        self.assertEqual(info["code"], "A0")
        self.assertAlmostEqual(info["margin_x_mm"], 15.45, places=1)

        info = classify(1516.9, 872.1, PROFILE)
        self.assertEqual(info["code"], "A0+1/4")

        info = classify(871.0, 624.1, PROFILE)
        self.assertEqual(info["code"], "A1")

        # 真实 PDF 常见 ±0.1mm 取整误差，不能判成未识别
        info = classify(297.0, 209.9, PROFILE)
        self.assertEqual(info["code"], "A4")

    def test_unknown_has_nearest(self) -> None:
        self.assertIsNone(classify(900, 900, PROFILE))
        near = nearest(900, 900, PROFILE)
        self.assertIn("code", near)
        self.assertGreater(near["distance_mm"], 0)


class ExcelRulesTest(unittest.TestCase):
    def test_numeric_code_warning(self) -> None:
        row = {
            "external_code": "1234567890123456789",
            "drawing_no": "18185NE5YKS01-001",
            "sheet_size": "A0",
            NUMERIC_FIELDS: "external_code",
        }
        issues = row_issues(row, PROFILE)
        self.assertTrue(any("丢精度" in item for item in issues))

    def test_missing_required(self) -> None:
        issues = row_issues({"drawing_no": "", "sheet_size": ""}, PROFILE)
        self.assertTrue(any("缺少必填" in item for item in issues))


class ReportTest(unittest.TestCase):
    def test_report_columns_and_summary(self) -> None:
        from openpyxl import load_workbook

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "对比结果.xlsx"
            write_report(
                str(path),
                PROFILE,
                [
                    {
                        "source_code": "PC5NE521101B25B43SD",
                        "drawing_no": "18185NE5YKS01-001",
                        "source_sheet": "A1",
                        "pdf_sheet": "A0",
                        "pdf_name": "x.pdf",
                        "verdict": "✗",
                        "diff_w_mm": 378.9,
                        "diff_h_mm": 278.1,
                        "match_mode": "exact",
                        "suggestion": "核对",
                        "output_file": "",
                        "note": "",
                    }
                ],
                {"finish_time": "now", "total": 1, "matched": 1, "clean": False},
            )
            workbook = load_workbook(path)
            sheet = workbook["对比结果"]
            self.assertEqual(sheet.max_column, 12)
            self.assertEqual(sheet["F1"].value, "图幅是否一致")
            self.assertTrue(sheet.auto_filter.ref)
            self.assertIn("汇总", workbook.sheetnames)
            workbook.close()


class PdfBoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        import pymupdf

        cls.pymupdf = pymupdf
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.blank = cls.dir / "blank-a0.pdf"
        page = pymupdf.open()
        page.new_page(width=1219.9 * 72 / 25.4, height=872.1 * 72 / 25.4)
        page.save(cls.blank)
        page.close()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def test_stamp_and_idempotent(self) -> None:
        info = detect(str(self.blank), PROFILE)
        self.assertEqual(info["code"], "A0")
        first = self.dir / "stamped.pdf"
        second = self.dir / "second.pdf"
        result = stamp_pdf(str(self.blank), str(first), PROFILE, info)
        self.assertTrue(result["stamped"])
        result = stamp_pdf(str(first), str(second), PROFILE, detect(str(first), PROFILE))
        self.assertFalse(result["stamped"])
        self.assertEqual(result["reason"], "already_stamped")
        self.assertFalse(second.exists())

    def test_encrypted_raises_code(self) -> None:
        encrypted = self.dir / "encrypted.pdf"
        doc = self.pymupdf.open(self.blank)
        doc.save(
            encrypted,
            encryption=self.pymupdf.PDF_ENCRYPT_AES_256,
            owner_pw="owner",
            user_pw="user",
        )
        doc.close()
        with self.assertRaises(SheetDetectError) as ctx:
            detect(str(encrypted), PROFILE)
        self.assertEqual(ctx.exception.code, "PDF_ENCRYPTED")

    def test_multipage(self) -> None:
        multi = self.dir / "multi.pdf"
        doc = self.pymupdf.open()
        doc.new_page(width=842, height=595)
        doc.new_page(width=1191, height=842)
        doc.save(multi)
        doc.close()
        info = detect(str(multi), PROFILE, page_index=1)
        self.assertEqual(info["page_count"], 2)
        self.assertEqual(info["code"], "A3")


class MetaTest(unittest.TestCase):
    def test_version(self) -> None:
        self.assertEqual(__version__, "0.2.0")

    def test_scan_case_and_signed(self) -> None:
        from drw.pipeline import _scan_pdfs

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.pdf").write_bytes(b"")
            (root / "b.PDF").write_bytes(b"")
            (root / "c_signed.pdf").write_bytes(b"")
            (root / "d_signed.PDF").write_bytes(b"")
            signed_dir = root / "签字PDF"
            signed_dir.mkdir()
            (signed_dir / "e.pdf").write_bytes(b"")
            names = sorted(path.name for path in _scan_pdfs(str(root), True, str(signed_dir)))
            self.assertEqual(names, ["a.pdf", "b.PDF"])

    def test_profile_columns_valid(self) -> None:
        from drw.report import DEFAULT_COLUMNS

        valid = {item["key"] for item in DEFAULT_COLUMNS}
        for column in PROFILE["report"]["columns"]:
            self.assertIn(column["key"], valid)


if __name__ == "__main__":
    unittest.main()
