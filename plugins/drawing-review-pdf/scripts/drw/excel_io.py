"""图纸清单读取：Excel → 标准字段，并按 profile 拼出 PDF 文件名。"""

from __future__ import annotations

import datetime as _dt
import re
from typing import Any

from .profile import ProfileError, resolve_columns

NUMERIC_FIELDS = "__numeric_fields__"


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, _dt.datetime):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, _dt.date):
        return value.isoformat()
    return str(value).strip()


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def load_rows(excel_path: str, profile: dict[str, Any]) -> list[dict[str, str]]:
    """读取清单，返回标准字段列表。

    表头行不假定固定在第 1 行：在 profile.excel.header_scan_rows 范围内扫，
    取命中列别名最多的一行。这样既能吃原工具的清单，也能吃人写的表。

    额外写入 ``__numeric_fields__``：记录哪些字段在 Excel 里是数字格式，
    供上层判断 19 位编码是否已经丢精度。
    """
    from openpyxl import load_workbook

    cfg = profile["excel"]
    workbook = load_workbook(filename=excel_path, data_only=True, read_only=True)
    try:
        sheet_name = cfg.get("sheet")
        sheet = workbook[sheet_name] if sheet_name else workbook[workbook.sheetnames[0]]
        raw_rows = [list(row) for row in sheet.iter_rows(values_only=True)]
    finally:
        workbook.close()

    scan_rows = int(cfg.get("header_scan_rows", 8))
    header_index = None
    mapping: dict[str, int] = {}
    for index, row in enumerate(raw_rows[:scan_rows]):
        try:
            candidate = resolve_columns(row, profile)
        except ProfileError:
            continue
        if len(candidate) > len(mapping):
            header_index, mapping = index, candidate

    if header_index is None:
        raise ProfileError(
            f"{excel_path} 前 {scan_rows} 行没找到清单表头；"
            "请核对列名或修改 profile.excel.columns 的别名"
        )

    defaults = cfg.get("defaults") or {}
    keys = list(cfg["columns"].keys())
    rows: list[dict[str, str]] = []
    for raw in raw_rows[header_index + 1 :]:
        record: dict[str, str] = {}
        numeric: list[str] = []
        for field in keys:
            position = mapping.get(field)
            if position is not None and position < len(raw):
                value = raw[position]
                record[field] = _cell_text(value)
                if _is_number(value):
                    numeric.append(field)
            else:
                record[field] = ""
        for field, value in defaults.items():
            record.setdefault(field, value)
            if not record.get(field):
                record[field] = str(value)
        if numeric:
            record[NUMERIC_FIELDS] = ",".join(numeric)
        if not any(record.get(field) for field in keys):
            continue
        rows.append(record)

    return rows


def build_filename(row: dict[str, str], profile: dict[str, Any]) -> str:
    """按 profile 模板拼 PDF 文件名，例如 ``外部编码 + 版本 + 状态 (图号).pdf``。"""
    template = profile["excel"]["filename_template"]
    try:
        return template.format(**row)
    except (KeyError, IndexError, ValueError) as exc:
        raise ProfileError(f"filename_template 拼装失败: {exc}") from exc


def row_issues(row: dict[str, str], profile: dict[str, Any]) -> list[str]:
    """逐行校验必填字段、编码长度与数字格式，返回可读问题列表。"""
    cfg = profile["excel"]
    issues: list[str] = []

    for field in cfg.get("required", []):
        if not row.get(field, "").strip():
            issues.append(f"缺少必填字段「{field}」")

    numeric = set(filter(None, row.get(NUMERIC_FIELDS, "").split(",")))
    for field, rule in (cfg.get("field_rules") or {}).items():
        value = row.get(field, "").strip()
        if not value:
            continue
        label = rule.get("label", field)
        length = rule.get("length")
        if length and len(value) != int(length):
            issues.append(f"「{label}」长度 {len(value)}，应为 {length} 位")
        pattern = rule.get("pattern")
        if pattern and re.fullmatch(pattern, value) is None:
            issues.append(f"「{label}」格式不符合 {pattern}")
        if field in numeric:
            issues.append(f"「{label}」在 Excel 里是数字格式，超过 15 位会丢精度，请改为文本")

    drawing_no = row.get("drawing_no", "").strip()
    if drawing_no and any(ch.isspace() for ch in drawing_no):
        issues.append("图号里含空白，容易匹配不上 PDF 文件名")

    return issues


def iter_required_ok(row: dict[str, str], profile: dict[str, Any]) -> bool:
    return all(row.get(field) for field in profile["excel"]["required"])
