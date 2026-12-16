"""对比结果 Excel 输出：主表 + 汇总页。"""

from __future__ import annotations

import os
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

HEADER_FILL = PatternFill("solid", fgColor="DDEBF7")
MISMATCH_FONT = Font(color="C00000")
MATCH_FONT = Font(color="2E7D32")
MISSING_FONT = Font(color="C55A11")
UNKNOWN_FONT = Font(color="7F7F7F")
THIN = Side(style="thin", color="D9D9D9")

DEFAULT_COLUMNS: list[dict[str, Any]] = [
    {"key": "source_code", "label": "源外部编码", "width": 21},
    {"key": "drawing_no", "label": "源图号", "width": 24},
    {"key": "source_sheet", "label": "源图幅", "width": 10},
    {"key": "pdf_sheet", "label": "PDF图幅", "width": 10},
    {"key": "pdf_name", "label": "PDF文件名", "width": 48},
    {"key": "verdict", "label": "图幅是否一致", "width": 12},
    {"key": "diff_w_mm", "label": "宽差(mm)", "width": 10},
    {"key": "diff_h_mm", "label": "高差(mm)", "width": 10},
    {"key": "match_mode", "label": "匹配方式", "width": 18},
    {"key": "suggestion", "label": "建议", "width": 34},
    {"key": "output_file", "label": "输出文件", "width": 44},
    {"key": "note", "label": "备注", "width": 34},
]


def _columns(profile: dict[str, Any]) -> list[dict[str, Any]]:
    raw = profile.get("report", {}).get("columns") or []
    if not raw:
        return DEFAULT_COLUMNS
    if all(isinstance(item, str) for item in raw):
        spec = [dict(item) for item in DEFAULT_COLUMNS]
        for index, label in enumerate(raw[: len(spec)]):
            spec[index]["label"] = label
        return spec
    return [{**item, "width": item.get("width", 18)} for item in raw]


def _summary_rows(profile: dict[str, Any], summary: dict[str, Any]) -> list[tuple[str, Any]]:
    from . import __version__

    return [
        ("插件版本", __version__),
        ("Profile ID", profile.get("id", "")),
        ("Profile 名称", profile.get("name", "")),
        ("运行时间", summary.get("finish_time", "")),
        ("清单", summary.get("excel", "")),
        ("PDF 目录", summary.get("pdf_dir", "")),
        ("输出目录", summary.get("out_dir", "")),
        ("清单行数", summary.get("total", 0)),
        ("找到 PDF", summary.get("matched", 0)),
        ("缺失", summary.get("missing", 0)),
        ("读取失败", summary.get("read_failed", 0)),
        ("图幅未识别", summary.get("unknown_size", 0)),
        ("源图幅为空", summary.get("blank_source", 0)),
        ("图幅一致", summary.get("size_match", 0)),
        ("图幅不一致", summary.get("size_mismatch", 0)),
        ("生成签字 PDF", summary.get("stamped", 0)),
        ("跳过已签", summary.get("stamp_skipped", 0)),
        ("签字失败", summary.get("stamp_failed", 0)),
        ("清单告警行", summary.get("issue_rows", 0)),
        ("结论", "全部通过" if summary.get("clean") else "存在差异或告警，见主表"),
    ]


def _verdict_font(verdict: str) -> Font | None:
    if verdict == "✓":
        return MATCH_FONT
    if verdict == "✗":
        return MISMATCH_FONT
    if verdict == "缺失":
        return MISSING_FONT
    if verdict in ("未识别", "读取失败"):
        return UNKNOWN_FONT
    return None


def write_report(
    path: str,
    profile: dict[str, Any],
    results: list[dict[str, Any]],
    summary: dict[str, Any] | None = None,
) -> str:
    columns = _columns(profile)
    report_cfg = profile.get("report", {})
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = report_cfg.get("sheet_name", "对比结果")

    sheet.append([column["label"] for column in columns])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.fill = HEADER_FILL
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    sheet.row_dimensions[1].height = 28

    verdict_column = next(
        (index + 1 for index, column in enumerate(columns) if column["key"] == "verdict"),
        None,
    )

    for row_index, item in enumerate(results, start=2):
        values = [item.get(column["key"], "") for column in columns]
        sheet.append(values)
        for col_index, (column, value) in enumerate(zip(columns, values), start=1):
            cell = sheet.cell(row=row_index, column=col_index)
            cell.border = Border(bottom=THIN)
            cell.alignment = Alignment(vertical="top", wrap_text=column["key"] in ("suggestion", "note", "output_file"))
            if column["key"] in ("diff_w_mm", "diff_h_mm"):
                cell.alignment = Alignment(horizontal="right", vertical="top")
                if isinstance(value, (int, float)):
                    cell.number_format = "0.0"
            if column["key"] == "output_file" and value:
                cell.hyperlink = str(value)
                cell.font = Font(color="0563C1", underline="single")

        if verdict_column:
            verdict = item.get("verdict", "")
            font = _verdict_font(verdict)
            if font:
                sheet.cell(row=row_index, column=verdict_column).font = font

    for index, column in enumerate(columns, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = float(column.get("width", 18))

    sheet.freeze_panes = "A2"
    if results:
        sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{len(results) + 1}"

    if summary is not None:
        info = workbook.create_sheet(report_cfg.get("summary_sheet", "汇总"))
        info.append(["项目", "值"])
        for cell in info[1]:
            cell.font = Font(bold=True)
            cell.fill = HEADER_FILL
        info.column_dimensions["A"].width = 18
        info.column_dimensions["B"].width = 72
        for key, value in _summary_rows(profile, summary):
            info.append([key, value])
        info.freeze_panes = "A2"

    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    workbook.save(path)
    return path
