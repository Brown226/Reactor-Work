"""读 Excel 清单：表头别名匹配、空行跳过、单元格转文本。"""

from __future__ import annotations

import datetime as _dt
from pathlib import Path
from typing import Any

from .errors import DgenError


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float):
        # Excel 里整数常被读成 1.0，去掉无意义的 .0
        if value.is_integer():
            return str(int(value))
        return repr(value).rstrip("0").rstrip(".")
    if isinstance(value, _dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, _dt.date):
        return value.strftime("%Y-%m-%d")
    return str(value).strip()


def _open_workbook(path: Path):
    suffix = path.suffix.lower()
    if suffix == ".xls":
        raise DgenError(
            "不支持 .xls 旧格式",
            hint="用 Excel 打开后另存为 .xlsx，或改用 .xlsx 清单。",
            code="XLS_UNSUPPORTED",
        )
    try:
        from openpyxl import load_workbook
    except ImportError as exc:  # pragma: no cover
        raise DgenError(
            "缺少依赖 openpyxl",
            hint="离线环境请随插件目录下发 openpyxl wheel，或用已装该包的 Python 运行时。",
            code="DEP_MISSING",
        ) from exc
    return load_workbook(path, data_only=True, read_only=True)


def _build_alias_map(profile: dict[str, Any]) -> dict[str, list[str]]:
    """规范列名 → 可接受的表头写法（含自己）。"""
    aliases: dict[str, list[str]] = {}
    for canonical, extra in profile["excel"].get("columns", {}).items():
        names = [canonical]
        if isinstance(extra, str):
            names.append(extra)
        elif isinstance(extra, list):
            names.extend(str(x) for x in extra)
        aliases[canonical] = names
    return aliases


def _match_header(header: str, aliases: dict[str, list[str]]) -> str | None:
    text = header.strip()
    if not text:
        return None
    for canonical, names in aliases.items():
        if text in names:
            return canonical
    # 精确匹配不到时退一步做去空白包含匹配，容忍「图 号」这类写法
    squashed = text.replace(" ", "")
    for canonical, names in aliases.items():
        for name in names:
            if squashed == name.replace(" ", ""):
                return canonical
    return None


def load_rows(
    excel_path: str | Path,
    profile: dict[str, Any],
) -> tuple[list[dict[str, str]], dict[str, Any]]:
    """返回 (数据行, 元信息)。数据行是 {规范列名: 文本}。"""
    path = Path(excel_path)
    if not path.is_file():
        raise DgenError(f"清单不存在: {path}", code="EXCEL_MISSING")

    workbook = _open_workbook(path)
    try:
        sheets = workbook.worksheets
        index = int(profile["excel"].get("sheet_index", 0))
        if not sheets:
            raise DgenError("Excel 里没有工作表", code="EXCEL_EMPTY")
        if index >= len(sheets):
            raise DgenError(
                f"工作表序号 {index} 超出范围（共 {len(sheets)} 个）",
                code="SHEET_INDEX",
            )
        sheet = sheets[index]

        rows_iter = sheet.iter_rows(values_only=True)
        header_raw: list[str] = []
        header_row_no = 0
        scan_limit = int(profile["excel"].get("header_scan_rows", 1))
        for offset, row in enumerate(rows_iter):
            if offset >= scan_limit:
                break
            texts = [_cell_text(c) for c in row]
            if any(texts):
                header_raw = texts
                header_row_no = offset + 1
                break

        if not header_raw:
            raise DgenError("前几行没有找到表头", code="HEADER_MISSING")

        aliases = _build_alias_map(profile)
        mapping: dict[int, str] = {}
        for col, header in enumerate(header_raw):
            canonical = _match_header(header, aliases)
            if canonical and canonical not in mapping.values():
                mapping[col] = canonical

        known = set(mapping.values())
        required = list(profile["excel"].get("required", []))
        missing = [c for c in required if c not in known]
        if missing:
            raise DgenError(
                "清单缺少必需列: " + "、".join(missing),
                hint="表头需包含这些列；列名可在 profile.excel.columns 里加别名。",
                code="COLUMN_MISSING",
                detail={"missing": missing, "headers": [h for h in header_raw if h]},
            )

        data: list[dict[str, str]] = []
        for row in rows_iter:
            record: dict[str, str] = {}
            has_value = False
            for col, canonical in mapping.items():
                text = _cell_text(row[col]) if col < len(row) else ""
                record[canonical] = text
                if text:
                    has_value = True
            if has_value:
                record["_row_no"] = str(len(data) + 2)
                data.append(record)
    finally:
        workbook.close()

    meta = {
        "excel": str(path.resolve()),
        "sheet": sheet.title,
        "header_row": header_row_no,
        "columns": sorted(known),
        "extra_headers": [h for h in header_raw if h and h not in {
            alias for names in aliases.values() for alias in names
        }],
        "rows": len(data),
    }
    return data, meta