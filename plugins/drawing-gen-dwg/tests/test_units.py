from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from dgen.attrs import (  # noqa: E402
    build_params,
    discipline_of,
    output_stem,
    parse_scale,
    template_name,
    wrap_text,
)
from dgen.cad import TemplateInfo  # noqa: E402
from dgen.excel_io import load_rows  # noqa: E402
from dgen.plan import build_plan  # noqa: E402
from dgen.profile import load_profile  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "案例清单-5NE.xlsx"
PROFILE = ROOT / "profiles" / "cnpe-c5.json"

ATTRS_1818 = [
    "A", "B", "C", "T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9",
    "T10", "T11", "T12", "T13", "T14", "T15", "T16", "T17", "T18", "T19",
    "专业", "专业英文", "共几张", "第几张", "图号", "图名", "图幅", "子项号",
    "子项名称", "子项名称英文", "工程号", "比例", "第几张", "英文图名",
]


class DgenAttrsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.profile = load_profile(PROFILE)
        cls.rows, cls.meta = load_rows(FIXTURE, cls.profile)

    def test_wrap_text(self) -> None:
        self.assertEqual(wrap_text("short", 10), "short")
        self.assertEqual(wrap_text("abcdefghij", 5), "abcde\\Pfghij")
        self.assertEqual(wrap_text("abc def ghi", 7), "abc\\Pdef ghi")

    def test_template_name(self) -> None:
        row = {"工程号": "1818", "图幅": "A0+1/4", "图纸方向": "H"}
        self.assertEqual(template_name(row, self.profile), "1818_A0+1_4_H.dwg")
        row2 = {"工程号": "1916", "图幅": "A0", "图纸方向": ""}
        self.assertEqual(template_name(row2, self.profile), "1916_A0.dwg")

    def test_parse_scale(self) -> None:
        self.assertEqual(parse_scale("1:50"), 50.0)
        self.assertEqual(parse_scale("1/100"), 100.0)
        self.assertEqual(parse_scale("50"), 50.0)
        self.assertEqual(parse_scale(""), 1.0)
        self.assertEqual(parse_scale("bad"), 1.0)

    def test_discipline(self) -> None:
        rules = self.profile["attributes"]["discipline"]["rules"]
        self.assertEqual(discipline_of("18185NE5YKS01-001", rules)["专业"], "仪控")
        self.assertEqual(discipline_of("18185NE5DQS01-001", rules)["专业英文"], "Electric")
        self.assertEqual(discipline_of("18185NE5JLS01-001", rules)["专业"], "辐射监测")
        self.assertEqual(discipline_of("18185NE5XXX01-001", rules), {})

    def test_build_params_mapping(self) -> None:
        row = self.rows[0]
        params, info = build_params(row, self.profile, index=1, total=1)
        self.assertEqual(params["T1"], "P")
        self.assertEqual(params["T2"], "C")
        self.assertEqual(params["T19"], "D")
        self.assertEqual(params["A"], "A")
        self.assertEqual(params["B"], "B")
        self.assertEqual(params["C"], "")
        self.assertEqual(params["共几张"], "1")
        self.assertEqual(params["第几张"], "1")
        self.assertEqual(params["专业"], "仪控")
        self.assertEqual(params["专业英文"], "I&C")
        self.assertEqual(info["scale"], 50.0)
        self.assertFalse(info["revision_overflow"])

        row_a = dict(self.rows[0], 版本="A")
        params_a, _ = build_params(row_a, self.profile, index=2, total=3)
        self.assertEqual(params_a["A"], "A")
        self.assertEqual(params_a["B"], "")
        self.assertEqual(params_a["第几张"], "2")

    def test_output_stem(self) -> None:
        row = self.rows[0]
        self.assertEqual(
            output_stem(row, self.profile, index=1, total=1),
            "PC5NE521101B25B43SDBCFC (18185NE5YKS01-001)",
        )
        self.assertEqual(
            output_stem(row, self.profile, index=2, total=3),
            "PC5NE521101B25B43SDBCFC2@3 (18185NE5YKS01-001)",
        )

    def test_plan(self) -> None:
        index = {
            "1818_A1.dwg": TemplateInfo(path="u:/模板/1818_A1.dwg", name="1818_A1.dwg", blocks={"标题栏": ATTRS_1818}),
            "1818_A0.dwg": TemplateInfo(path="u:/模板/1818_A0.dwg", name="1818_A0.dwg", blocks={"标题栏": ATTRS_1818}),
            "1818_A0+1_4.dwg": TemplateInfo(path="u:/模板/1818_A0+1_4.dwg", name="1818_A0+1_4.dwg", blocks={"标题栏": ATTRS_1818}),
        }
        with tempfile.TemporaryDirectory() as tmp:
            plan = build_plan(self.rows, self.profile, index, out_dir=tmp, skip_existing=True)
        self.assertEqual(plan["summary"]["rows"], 10)
        self.assertEqual(plan["summary"]["sheets"], 10)
        self.assertEqual(plan["summary"]["to_generate"], 10)
        self.assertEqual(plan["summary"]["errors"], 0)
        self.assertEqual(plan["summary"]["warnings"], 1)
        self.assertEqual(plan["error_codes"], {})
        self.assertEqual(plan["warning_codes"], {"TM_ROW_SKIPPED": 1})
        self.assertEqual(len(plan["tasks"]), 10)
        self.assertEqual(plan["tasks"][0]["template_name"], "1818_A1.dwg")

    def test_plan_missing_template_not_tm(self) -> None:
        index = {"1818_A1.dwg": TemplateInfo(path="u:/x", name="1818_A1.dwg", blocks={"标题栏": ATTRS_1818})}
        rows = [r for r in self.rows if r["_row_no"] == "2"]
        rows[0]["图幅"] = "A2"
        with tempfile.TemporaryDirectory() as tmp:
            plan = build_plan(rows, self.profile, index, out_dir=tmp)
        self.assertEqual(plan["summary"]["errors"], 1)
        self.assertEqual(plan["error_codes"]["TEMPLATE_MISSING"], 1)


if __name__ == "__main__":
    unittest.main()