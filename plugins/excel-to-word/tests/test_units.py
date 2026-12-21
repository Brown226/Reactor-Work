from __future__ import annotations

import hashlib
import io
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from eword.docx_io import generate_docx, list_placeholders, replace_text_placeholders  # noqa: E402
from eword.excel_io import export_template, load_rows, prepare_fields  # noqa: E402
from eword.naming import generate_filename, sanitize_filename  # noqa: E402
from eword.profile import load_profile  # noqa: E402
from eword.runner import run_batch  # noqa: E402


class ExcelToWordTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(ROOT / "tests"))
        import make_fixture

        cls.fixtures = ROOT / "tests" / "fixtures"
        make_fixture.main()
        cls.excel = cls.fixtures / "sample.xlsx"
        cls.template = cls.fixtures / "sample_template.docx"
        cls.profile = load_profile(ROOT / "profiles" / "default.json")

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="eword_test_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_load_rows_split_and_skip_empty(self) -> None:
        headers, rows, meta = load_rows(self.excel, self.profile)
        self.assertEqual(meta["sheet"], "清单")
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0]["外部编码"], "PC5NE521101B25B43SD")
        self.assertEqual(rows[0]["T1"], "P")
        self.assertEqual(rows[0]["T2"], "C")
        self.assertEqual(rows[0]["T19"], "D")
        self.assertEqual(rows[0]["T20" if "T20" in rows[0] else "T19"], "D")
        # 空行被跳过，第三行数据实际 Excel 行号应为 5
        self.assertEqual(rows[2]["_row_no"], "5")
        self.assertIn("外部编码", headers)

    def test_prepare_fields_english_major(self) -> None:
        _h, rows, _m = load_rows(self.excel, self.profile)
        fields = prepare_fields(rows[0])
        self.assertEqual(fields["专业"], "仪控")
        self.assertEqual(fields["英文专业"], "I&C")

    def test_filename(self) -> None:
        _h, rows, _m = load_rows(self.excel, self.profile)
        name = generate_filename(rows[0], self.profile, 1)
        self.assertEqual(name, "PC5NE521101B25B43SDBCFC (INT-001)")
        self.assertEqual(sanitize_filename('a/b:c*?"<>|'), "a_b_c______")
        self.assertEqual(sanitize_filename("   "), "Untitled")

    def test_placeholder_text(self) -> None:
        fields = {"图号": "A-001", "版本": "B"}
        self.assertEqual(replace_text_placeholders("图号={{图号}} 版本={{版本}} 未知={{未知}}", fields),
                         "图号=A-001 版本=B 未知={{未知}}")

    def test_generate_docx_replaces_all_parts_and_embedded(self) -> None:
        before = hashlib.sha256(self.template.read_bytes()).hexdigest()
        _h, rows, _m = load_rows(self.excel, self.profile)
        out = self.tmp / "out.docx"
        stats = generate_docx(self.template, out, prepare_fields(rows[0]))
        self.assertGreaterEqual(stats["parts_changed"], 3)
        self.assertEqual(stats["embedded_total"], 1)
        self.assertEqual(stats["embedded_changed"], 1)
        # 原模板不被修改
        self.assertEqual(before, hashlib.sha256(self.template.read_bytes()).hexdigest())

        with zipfile.ZipFile(out, "r") as zf:
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn("18185NE5YKS01-001", doc_xml)
            self.assertIn("INT-001", doc_xml)
            self.assertNotIn("{{图号}}", doc_xml)
            self.assertIn("PC5NE521101B25B43SD", doc_xml)
            header_xml = zf.read("word/header1.xml").decode("utf-8")
            self.assertIn("5NE +8.50m 电缆主托盘剖面图（一）", header_xml)
            footer_xml = zf.read("word/footer1.xml").decode("utf-8")
            self.assertIn("CFC", footer_xml)
            embedded = zf.read("word/embeddings/oleObject1.xlsx")
        with zipfile.ZipFile(io.BytesIO(embedded), "r") as nested:
            sheet_names = [n for n in nested.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")]
            self.assertTrue(sheet_names)
            sheet_xml = nested.read(sheet_names[0]).decode("utf-8")
            self.assertIn("T1=P T2=C", sheet_xml)
            self.assertIn("图号=18185NE5YKS01-001", sheet_xml)
            self.assertIn("仪控", sheet_xml)
            self.assertIn("I&amp;C", sheet_xml)
            self.assertIn("INT-001", sheet_xml)
            self.assertNotIn("{{T1}}", sheet_xml)

    def test_run_batch_rows_and_conflict_skip(self) -> None:
        out = self.tmp / "out"
        result = run_batch(
            excel_path=self.excel,
            template_path=self.template,
            out_dir=out,
            profile=self.profile,
            rows=[2],
            log=lambda _m: None,
        )
        self.assertEqual(result["summary"]["ok"], 1)
        files = list(out.glob("*.docx"))
        self.assertEqual(len(files), 1)
        self.assertIn("001", files[0].name)

        result2 = run_batch(
            excel_path=self.excel,
            template_path=self.template,
            out_dir=out,
            profile=self.profile,
            rows=[2],
            conflict="skip",
            log=lambda _m: None,
        )
        self.assertEqual(result2["summary"]["skipped"], 1)

    def test_export_template(self) -> None:
        out = self.tmp / "template.xlsx"
        export_template(out)
        self.assertTrue(out.is_file())
        from openpyxl import load_workbook

        wb = load_workbook(out)
        ws = wb.active
        self.assertEqual(ws.title, "模板")
        self.assertEqual(ws["A1"].value, "工程号")
        self.assertEqual(ws["H1"].value, "外部编码")
        self.assertTrue(ws["A1"].font.bold)
        self.assertEqual(ws.freeze_panes, "A2")

    def test_list_placeholders(self) -> None:
        placeholders = list_placeholders(self.template)
        for name in ["图号", "版本", "内部编码", "外部编码", "工程号", "图名", "T1", "T2", "专业", "英文专业"]:
            self.assertIn(name, placeholders)


if __name__ == "__main__":
    unittest.main()