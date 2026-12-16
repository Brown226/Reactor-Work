"""输出报告：生成报告.xlsx（给人看）+ run.json（给 Agent 看）。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .errors import DgenError

HEADERS = [
    ("row", "清单行号"),
    ("drawing_no", "图号"),
    ("external_code", "外部编码"),
    ("revision", "版本"),
    ("sheet_size", "图幅"),
    ("sheet", "第几张/共几张"),
    ("template_name", "模板"),
    ("out_name", "输出文件"),
    ("status", "状态"),
    ("elapsed", "耗时(s)"),
    ("message", "说明"),
]


def _status_text(record: dict[str, Any]) -> str:
    return "成功" if record.get("status") == "ok" else "失败"


def write_report(
    path: str | Path,
    *,
    plan: dict[str, Any],
    result: dict[str, Any],
    excel_path: str = "",
    template_dir: str = "",
) -> str:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)

    by_key = {(r["row"], r["out_name"]): r for r in result.get("records", [])}
    tasks = plan.get("tasks", [])

    rows: list[list[Any]] = []
    for task in tasks:
        record = by_key.get((task["row"], task["out_name"]))
        if task.get("skip"):
            status, message, elapsed = "跳过（已存在）", "", ""
        elif record:
            status = _status_text(record)
            message = record.get("error", "")
            elapsed = record.get("elapsed", "")
        else:
            status, message, elapsed = "未执行", "", ""
        rows.append(
            [
                task["row"],
                task["drawing_no"],
                task["external_code"],
                task["revision"],
                task["sheet_size"],
                f"{task['sheet_index']}/{task['sheet_total']}",
                task["template_name"],
                task["out_name"],
                status,
                elapsed,
                message,
            ]
        )

    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
    except ImportError as exc:  # pragma: no cover
        raise DgenError(
            "缺少依赖 openpyxl，无法写报告",
            code="DEP_MISSING",
            hint="离线环境随插件下发 openpyxl wheel。",
        ) from exc

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "生成结果"

    header_fill = PatternFill("solid", fgColor="DDEBF7")
    for col, (_, title) in enumerate(HEADERS, start=1):
        cell = sheet.cell(row=1, column=col, value=title)
        cell.font = Font(bold=True)
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for row_idx, values in enumerate(rows, start=2):
        for col_idx, value in enumerate(values, start=1):
            cell = sheet.cell(row=row_idx, column=col_idx, value=value)
            cell.alignment = Alignment(vertical="center", wrap_text=col_idx in (8, 11))

    widths = [8, 24, 24, 6, 8, 12, 18, 46, 14, 9, 40]
    for idx, width in enumerate(widths, start=1):
        sheet.column_dimensions[sheet.cell(row=1, column=idx).column_letter].width = width
    sheet.freeze_panes = "A2"

    summary = result.get("summary", {})
    info = workbook.create_sheet("运行摘要")
    pairs = [
        ("清单", excel_path),
        ("模板目录", template_dir),
        ("输出目录", plan.get("out_dir", "")),
        ("图签块名", plan.get("block", "")),
        ("清单行数", summary.get("total", 0)),
        ("计划张数", plan.get("sheets", 0)),
        ("成功", summary.get("ok", 0)),
        ("失败", summary.get("failed", 0)),
        ("跳过", summary.get("skipped", 0)),
        ("耗时(s)", summary.get("elapsed", 0)),
        ("预检错误", len(plan.get("errors", []))),
        ("预检警告", len(plan.get("warnings", []))),
    ]
    for row_idx, (key, value) in enumerate(pairs, start=1):
        info.cell(row=row_idx, column=1, value=key).font = Font(bold=True)
        info.cell(row=row_idx, column=2, value=value)
    info.column_dimensions["A"].width = 16
    info.column_dimensions["B"].width = 70

    if plan.get("errors") or plan.get("warnings"):
        issue_sheet = workbook.create_sheet("预检问题")
        for col, title in enumerate(["类型", "代码", "清单行", "图号", "模板", "说明"], start=1):
            cell = issue_sheet.cell(row=1, column=col, value=title)
            cell.font = Font(bold=True)
            cell.fill = header_fill
        row_cursor = 2
        for kind, bucket in (("错误", plan.get("errors", [])), ("警告", plan.get("warnings", []))):
            for issue in bucket:
                values = [
                    kind,
                    issue.get("code", ""),
                    issue.get("row", ""),
                    issue.get("drawing_no", ""),
                    issue.get("template", ""),
                    issue.get("message", ""),
                ]
                for col, value in enumerate(values, start=1):
                    issue_sheet.cell(row=row_cursor, column=col, value=value)
                row_cursor += 1
        for idx, width in enumerate([8, 22, 10, 24, 18, 70], start=1):
            issue_sheet.column_dimensions[
                issue_sheet.cell(row=1, column=idx).column_letter
            ].width = width
        issue_sheet.freeze_panes = "A2"

    workbook.save(out)
    return str(out)


def write_json(
    path: str | Path,
    *,
    plan: dict[str, Any],
    result: dict[str, Any],
    extra: dict[str, Any] | None = None,
) -> str:
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "summary": result.get("summary", {}),
        "plan_summary": plan.get("summary", {}),
        "errors": plan.get("errors", []),
        "warnings": plan.get("warnings", []),
        "records": result.get("records", []),
    }
    if extra:
        payload.update(extra)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(out)