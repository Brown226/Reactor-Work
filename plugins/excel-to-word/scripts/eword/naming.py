"""文件命名：对齐源程序 FileNameHelper.cs。"""

from __future__ import annotations

import re
from typing import Any, Mapping

_INVALID_CHARS = re.compile(r'[\\/:*?"<>|\r\n\t]')
_PLACEHOLDER = re.compile(r"\{([^}]+)\}")


def get_value(row: Mapping[str, str], field: str) -> str:
    """大小写不敏感地取字段值。"""
    if not field:
        return ""
    if field in row:
        return str(row.get(field, "") or "")
    target = field.strip().casefold()
    for key, value in row.items():
        if str(key).strip().casefold() == target:
            return str(value or "")
    return ""


def first_column_value(row: Mapping[str, str]) -> str:
    for key, value in row.items():
        if str(key).startswith("_"):
            continue
        return str(value or "")
    return ""


def sanitize_filename(name: str) -> str:
    if not name:
        return "Untitled"
    sanitized = _INVALID_CHARS.sub("_", name).strip().strip(".")
    if len(sanitized) > 150:
        sanitized = sanitized[:150]
    if not sanitized.strip():
        sanitized = "Untitled"
    return sanitized


def generate_filename(
    row: Mapping[str, str],
    profile: dict[str, Any],
    row_index: int = 1,
) -> str:
    output_cfg = profile.get("output", {})
    fmt = str(output_cfg.get("filename_format", "") or "")
    raw = ""
    if fmt.strip():
        def repl(match: re.Match[str]) -> str:
            field = match.group(1).strip()
            if not field:
                return ""
            return get_value(row, field)

        raw = _PLACEHOLDER.sub(repl, fmt)
        raw = re.sub(r"\s+", " ", raw).strip()

    if not raw.strip():
        field = str(output_cfg.get("filename_field", "") or "").strip()
        if field:
            raw = get_value(row, field)

    if not raw.strip():
        raw = first_column_value(row)

    if not raw.strip():
        raw = f"Row_{row_index:04d}"

    return sanitize_filename(raw)


def resolve_output_path(
    directory: str | Any,
    stem: str,
    extension: str,
    strategy: str,
) -> tuple[str | None, bool]:
    """返回 (最终路径, 是否跳过)。strategy: overwrite / skip。"""
    from pathlib import Path

    path = Path(directory) / f"{stem}{extension}"
    if path.exists() and str(strategy).strip().lower() == "skip":
        return None, True
    return str(path), False