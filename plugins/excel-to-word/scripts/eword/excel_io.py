"""读取 Excel 清单：对齐源程序 ExcelReader.cs。

- 表头第 1 行（或 profile.excel.header_row）
- 数据从第 2 行开始，空行可跳过
- 外部编码按位拆分为 T1~T19 虚拟字段
- 值统一转文本，避免 1.0 之类尾数
"""

from __future__ import annotations

import datetime as _dt
from pathlib import Path
from typing import Any

from .errors import EwordError


def cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return repr(value).rstrip("0").rstrip(".")
    if isinstance(value, _dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, _dt.date):
        return value.strftime("%Y-%m-%d")
    return str(value).strip()


def _open_workbook(path: Path):
    if path.suffix.lower() == ".xls":
        raise EwordError(
            "不支持 .xls 旧格式",
            hint="用 Excel 打开后另存为 .xlsx，或改用 .xlsx 清单。",
            code="XLS_UNSUPPORTED",
        )
    try:
        from openpyxl import load_workbook
    except ImportError as exc:  # pragma: no cover
        raise EwordError(
            "缺少依赖 openpyxl",
            hint="离线环境请随插件目录下发 openpyxl wheel，或使用已装该包的 Python 运行时。",
            code="DEP_MISSING",
        ) from exc
    return load_workbook(path, data_only=True, read_only=True)


def split_external_code(code: str, count: int = 19) -> dict[str, str]:
    code = code or ""
    return {f"T{i}": (code[i - 1] if i <= len(code) else "") for i in range(1, count + 1)}


def load_rows(
    excel_path: str | Path,
    profile: dict[str, Any],
) -> tuple[list[str], list[dict[str, str]], dict[str, Any]]:
    path = Path(excel_path)
    if not path.is_file():
        raise EwordError(f"Excel 清单不存在: {path}", code="EXCEL_MISSING")

    cfg = profile.get("excel", {})
    workbook = _open_workbook(path)
    try:
        sheet_name = str(cfg.get("sheet_name", "") or "").strip()
        worksheet = None
        if sheet_name:
            for ws in workbook.worksheets:
                if ws.title.casefold() == sheet_name.casefold():
                    worksheet = ws
                    break
            if worksheet is None:
                raise EwordError(f"未找到工作表: {sheet_name}", code="SHEET_NOT_FOUND")
        else:
            if not workbook.worksheets:
                raise EwordError("Excel 里没有工作表", code="EXCEL_EMPTY")
            worksheet = workbook.worksheets[0]

        header_row = max(1, int(cfg.get("header_row", 1) or 1))
        all_rows = list(worksheet.iter_rows(values_only=True))
        if len(all_rows) < header_row:
            raise EwordError("Excel 为空，未找到表头", code="HEADER_MISSING")

        raw_headers = all_rows[header_row - 1]
        # 去掉尾部完全空白的列
        last_col = 0
        for idx, value in enumerate(raw_headers):
            if cell_text(value):
                last_col = idx + 1
        if last_col == 0:
            raise EwordError("Excel 第 1 行没有表头", code="HEADER_MISSING")

        headers: list[str] = []
        for idx in range(last_col):
            text = cell_text(raw_headers[idx]) if idx < len(raw_headers) else ""
            headers.append(text if text else f"Column{idx + 1}")

        external_col = str(cfg.get("external_code_column", "外部编码") or "外部编码")
        split_count = int(cfg.get("split_count", 19) or 19)
        skip_empty = bool(cfg.get("skip_empty_rows", True))

        rows: list[dict[str, str]] = []
        for offset, rawrow in enumerate(all_rows[header_row:], start=header_row + 1):
            values = list(rawrow)
            has_value = any(cell_text(v) for v in values)
            if skip_empty and not has_value:
                continue
            row: dict[str, str] = {}
            for col_idx, header in enumerate(headers):
                value = cell_text(values[col_idx]) if col_idx < len(values) else ""
                row[header] = value
            # 外部编码按位拆分到 T1~T19
            code = ""
            for key, value in row.items():
                if key.strip().casefold() == external_col.strip().casefold():
                    code = value
                    break
            row.update(split_external_code(code, split_count))
            row["_row_no"] = str(offset)
            rows.append(row)
    finally:
        workbook.close()

    meta = {
        "excel": str(path.resolve()),
        "sheet": worksheet.title,
        "header_row": header_row,
        "headers": headers,
        "rows": len(rows),
    }
    return headers, rows, meta


def prepare_fields(row: dict[str, str]) -> dict[str, str]:
    """把行数据整理成占位符替换映射（键统一小写，便于大小写不敏感匹配）。"""
    values: dict[str, str] = {}
    for key, value in row.items():
        if str(key).startswith("_"):
            continue
        values[str(key).strip().casefold()] = str(value or "")
    # 与源程序保持兼容：仪控行未显式提供英文专业时填 I&C
    major = values.get("专业", "")
    if "英文专业" not in values or not values.get("英文专业"):
        if major == "仪控":
            values["英文专业"] = "I&C"
        else:
            values.setdefault("英文专业", "")
    return values


BASE_TEMPLATE_HEADERS = [
    "工程号",
    "系统号",
    "系统名称",
    "英文系统名称",
    "专业",
    "子项号",
    "子项名称",
    "外部编码",
    "内部编码",
    "图名",
    "英文图名",
    "版本",
    "图纸状态",
]


def export_template(output_path: str | Path) -> str:
    """导出标准 Excel 模板（对齐源程序 TempExcelGenerator.ExportTemplate）。"""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "模板"
    for col_idx, header in enumerate(BASE_TEMPLATE_HEADERS, start=1):
        cell = sheet.cell(row=1, column=col_idx, value=header)
        cell.font = Font(bold=True)
        cell.alignment = Alignment(horizontal="center", vertical="center")
        sheet.column_dimensions[cell.column_letter].width = max(10, len(header) * 2 + 2)
    # 预留 100 行文本格式（与源程序一致）
    for row in sheet.iter_rows(min_row=1, max_row=101, min_col=1, max_col=len(BASE_TEMPLATE_HEADERS)):
        for cell in row:
            cell.number_format = "@"
    sheet.freeze_panes = "A2"
    workbook.save(out)
    return str(out)