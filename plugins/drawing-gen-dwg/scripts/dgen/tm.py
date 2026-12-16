"""Excel 侧产出：图纸目录、标准清单模板。

目录模板里的 {{#ROW}} 标记行决定数据区；其余 {{字段}} 用目录自身那一行填。
"""

from __future__ import annotations

import re
from copy import copy
from pathlib import Path
from typing import Any

from .errors import DgenError

PLACEHOLDER = re.compile(r"\{\{(.+?)\}\}")
STRIP_TITLE = [
    r"[（(]?图纸[（(]?文件[）)]?目录[）)]?$",
    r"图纸目录$",
    r"文件目录$",
]


def _match_key(var: str, data: dict[str, str]) -> str | None:
    target = var.strip().lower()
    for key in data:
        if key.strip().lower() == target:
            return key
    return None


def _replace(text: str, data: dict[str, str], *, sequence: int | None = None) -> str:
    """与源码 ReplacePlaceholders 对齐：#ROW 清除；序号优先；字段名大小写不敏感。"""

    def repl(match: re.Match[str]) -> str:
        var = match.group(1).strip()
        if var.upper().startswith("#ROW"):
            return ""
        if sequence is not None and var.strip().lower() == "序号":
            return str(sequence)
        key = _match_key(var, data)
        return data[key] if key else ""

    return PLACEHOLDER.sub(repl, text)


def supplement_title(title: str) -> str:
    text = (title or "").strip()
    for pattern in STRIP_TITLE:
        text = re.sub(pattern, "", text)
    return text.strip()


def build_header(row: dict[str, str], *, english: bool = False) -> dict[str, str]:
    values = dict(row)
    values["补充图名"] = supplement_title(row.get("图名", ""))
    values["英文补充图名"] = re.sub(
        r"Document Contents$", "", (row.get("英文图名", "") or "").strip()
    ).strip()
    if english and not values.get("英文补充图名"):
        values["英文补充图名"] = values["补充图名"]
    return values


def generate_index(
    template: str | Path,
    out_path: str | Path,
    rows: list[dict[str, str]],
    header_row: dict[str, str],
    *,
    log=lambda *_a, **_k: None,
) -> dict[str, Any]:
    try:
        from openpyxl import load_workbook
        from openpyxl.utils import get_column_letter
    except ImportError as exc:  # pragma: no cover
        raise DgenError(
            "缺少依赖 openpyxl，无法生成目录",
            code="DEP_MISSING",
            hint="离线环境随插件下发 openpyxl wheel。",
        ) from exc

    src = Path(template)
    if not src.is_file():
        raise DgenError(f"目录模板不存在: {src}", code="TM_TEMPLATE_MISSING")

    workbook = load_workbook(src)
    sheet = workbook.worksheets[0]

    mark_row = None
    for row in sheet.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and "{{#ROW}}" in cell.value:
                mark_row = cell.row
                cell.value = cell.value.replace("{{#ROW}}", "")
                break
        if mark_row:
            break

    if mark_row is None:
        raise DgenError(
            "目录模板里没有 {{#ROW}} 标记行",
            code="TM_MARKER_MISSING",
            hint="在目录数据行的任意单元格写 {{#ROW}}，程序据此定位数据区。",
            detail={"template": str(src)},
        )

    template_cells = {cell.column: copy(cell._style) for cell in sheet[mark_row]}
    template_height = sheet.row_dimensions[mark_row].height
    merges = [
        str(rng) for rng in sheet.merged_cells.ranges if rng.min_row == mark_row == rng.max_row
    ]
    merge_bounds = [
        (
            sheet.merged_cells.ranges[str_key].min_col,
            sheet.merged_cells.ranges[str_key].max_col,
        )
        for str_key in merges
        if str_key in sheet.merged_cells.ranges
    ]

    count = len(rows)
    if count > 1:
        sheet.insert_rows(mark_row + 1, count - 1)
        for offset in range(1, count):
            target_row = mark_row + offset
            for column, style in template_cells.items():
                sheet.cell(row=target_row, column=column)._style = copy(style)
            if template_height:
                sheet.row_dimensions[target_row].height = template_height
            for min_col, max_col in merge_bounds:
                sheet.merge_cells(
                    start_row=target_row, start_column=min_col,
                    end_row=target_row, end_column=max_col,
                )

    for offset, row_data in enumerate(rows):
        target_row = mark_row + offset
        seq = offset + 1
        raw_seq = (row_data.get("序号", "") or "").strip()
        if raw_seq.isdigit():
            seq = int(raw_seq)
        for cell in sheet[target_row]:
            if isinstance(cell.value, str) and "{{" in cell.value:
                cell.value = _replace(cell.value, row_data, sequence=seq)

    data_range = range(mark_row, mark_row + count)
    for row_index in range(1, sheet.max_row + 1):
        if row_index in data_range:
            continue
        for cell in sheet[row_index]:
            if isinstance(cell.value, str) and "{{" in cell.value:
                cell.value = _replace(cell.value, header_row)

    for row in sheet.iter_rows():
        for cell in row:
            if cell.value is not None:
                cell.number_format = "@"

    dest = Path(out_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(dest)
    log(f"目录已生成：{dest}（{count} 行）")
    return {"path": str(dest), "rows": count, "mark_row": mark_row}


SCHEDULE_HEADERS = [
    "工程号",
    "子项号",
    "子项名称",
    "子项名称英文",
    "外部编码",
    "图号",
    "图名",
    "英文图名",
    "版本",
    "图幅",
    "比例",
    "张数",
    "图纸状态",
    "图纸方向",
]

SCHEDULE_SAMPLE = [
    "1818",
    "5NE",
    "5NE电缆托盘",
    "5NE Cable Tray",
    "PC5NE521101B25B43SD",
    "18185NE5YKS01-001",
    "5NE +8.50m 电缆主托盘剖面图",
    "Main Cable Tray Sections Drawing",
    "B",
    "A0",
    "1:50",
    "1",
    "CFC",
    "",
]

HELP_LINES = [
    "",
    "【表头说明】",
    "、".join(SCHEDULE_HEADERS),
    "",
    "【图纸方向】",
    "填 H 表示横向图纸，查找模板时加 _H 后缀（如 1818_A0_H.dwg）；留空用普通模板。",
    "",
    "【张数】",
    "填 1 表示单张；填 2/3 会自动拆成多个 DWG，文件名带 1@2、2@2。",
    "",
    "【图幅】",
    "与模板文件名一致，如 A0、A1、A0+1/4；/ 会被转成 _ 参与模板检索。",
    "",
    "【专业】",
    "按图号自动判断（YKS→仪控、DQS→电气、JLS→辐射监测），不需要在表里填。",
    "",
    "【T1～T19】",
    "外部编码按位自动拆分填入 T1～T19，不需要在表里填。",
]


def export_schedule(path: str | Path, *, sample: bool = True) -> dict[str, Any]:
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
    except ImportError as exc:  # pragma: no cover
        raise DgenError("缺少依赖 openpyxl", code="DEP_MISSING") from exc

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "模板"
    header_fill = PatternFill("solid", fgColor="D9D9D9")

    for col, title in enumerate(SCHEDULE_HEADERS, start=1):
        cell = sheet.cell(row=1, column=col, value=title)
        cell.font = Font(bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")
        cell.number_format = "@"
        sheet.column_dimensions[cell.column_letter].width = max(12, len(title) * 2 + 4)

    if sample:
        for col, value in enumerate(SCHEDULE_SAMPLE, start=1):
            cell = sheet.cell(row=2, column=col, value=value)
            cell.number_format = "@"

    sheet.freeze_panes = "A2"

    help_sheet = workbook.create_sheet("使用说明")
    for idx, line in enumerate(["使用说明", *HELP_LINES], start=1):
        cell = help_sheet.cell(row=idx, column=1, value=line)
        cell.number_format = "@"
    help_sheet.column_dimensions["A"].width = 110

    dest = Path(path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(dest)
    return {"path": str(dest), "columns": SCHEDULE_HEADERS}