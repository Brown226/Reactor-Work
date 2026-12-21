"""输出报告与运行摘要（Excel 报告给用户看，JSON 给 Agent / 自动化读取）。"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from .errors import EwordError


def write_report(
    path: str | Path,
    records: list[dict[str, Any]],
    *,
    excel_path: str = "",
    template_path: str = "",
    out_dir: str = "",
) -> str:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
    except ImportError as exc:  # pragma: no cover
        raise EwordError(
            "缺少依赖 openpyxl，无法写报告",
            code="DEP_MISSING",
            hint="离线环境请随插件目录下发 openpyxl wheel。",
        ) from exc

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "生成结果"
    headers = [
        ("row", "清单行号"),
        ("file_name", "输出文件名"),
        ("status", "状态"),
        ("elapsed", "耗时(s)"),
        ("message", "说明"),
        ("embedded_total", "嵌入Excel数"),
        ("embedded_changed", "已替换Excel数"),
    ]
    header_fill = PatternFill("solid", fgColor="DDEBF7")
    for col, (_, title) in enumerate(headers, start=1):
        cell = sheet.cell(row=1, column=col, value=title)
        cell.font = Font(bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for row_idx, record in enumerate(records, start=2):
        values = [record.get(key, "") for key, _ in headers]
        for col_idx, value in enumerate(values, start=1):
            cell = sheet.cell(row=row_idx, column=col_idx, value=value)
            cell.alignment = Alignment(vertical="center", wrap_text=col_idx in (2, 5))

    widths = [9, 46, 10, 9, 48, 12, 14]
    for idx, width in enumerate(widths, start=1):
        sheet.column_dimensions[sheet.cell(row=1, column=idx).column_letter].width = width
    sheet.freeze_panes = "A2"

    info = workbook.create_sheet("运行摘要")
    pairs = [
        ("清单", excel_path),
        ("Word 模板", template_path),
        ("输出目录", out_dir),
        ("总行数", len(records)),
        ("成功", sum(1 for r in records if r.get("status") == "ok")),
        ("失败", sum(1 for r in records if r.get("status") == "failed")),
        ("跳过", sum(1 for r in records if r.get("status") == "skipped")),
    ]
    for row_idx, (key, value) in enumerate(pairs, start=1):
        info.cell(row=row_idx, column=1, value=key).font = Font(bold=True)
        info.cell(row=row_idx, column=2, value=value)
    info.column_dimensions["A"].width = 16
    info.column_dimensions["B"].width = 80
    workbook.save(out)
    return str(out)


def write_summary(path: str | Path, payload: dict[str, Any]) -> str:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(out)