"""Profile 读取、校验与列名解析。

Profile 是这个插件唯一的"业务规则"载体：列名映射、文件名拼装、图幅表、
签字框坐标都写在 JSON 里。换项目只换 profile，不改代码。
"""

from __future__ import annotations

import json
from typing import Any

from .textutil import fold, key


class ProfileError(ValueError):
    """Profile 结构不完整或字段非法。"""


def load(path: str) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)

    for section in ("excel", "sheet", "stamp", "report"):
        if section not in data:
            raise ProfileError(f"profile 缺少 {section} 段: {path}")

    required = data["excel"].get("required") or []
    if not required:
        raise ProfileError("profile.excel.required 不能为空")

    if not data["excel"].get("filename_template"):
        raise ProfileError("profile.excel.filename_template 不能为空")

    if "base_sizes" not in data["sheet"]:
        raise ProfileError("profile.sheet.base_sizes 不能为空")

    _validate_stamp(data, path)
    _validate_report(data, path)
    return data


def _validate_stamp(data: dict[str, Any], path: str) -> None:
    stamp = data["stamp"]
    labels = stamp.get("labels") or []
    layout = stamp.get("labels_layout") or {}
    offsets = layout.get("bottom_offsets_mm") or []
    if labels and offsets and len(labels) != len(offsets):
        raise ProfileError(
            f"{path}: stamp.labels ({len(labels)}) 与 "
            f"labels_layout.bottom_offsets_mm ({len(offsets)}) 数量不一致"
        )
    if labels and not offsets:
        raise ProfileError(f"{path}: 配置了 stamp.labels 但缺少 labels_layout.bottom_offsets_mm")

    box = stamp.get("box") or {}
    for field in ("right_inset_mm", "bottom_offset_mm", "width_mm", "height_mm"):
        if field not in box:
            raise ProfileError(f"{path}: stamp.box 缺少 {field}")

    if float(box["width_mm"]) <= 0 or float(box["height_mm"]) <= 0:
        raise ProfileError(f"{path}: stamp.box 宽高必须为正数")

    overrides = stamp.get("size_overrides") or {}
    if not isinstance(overrides, dict):
        raise ProfileError(f"{path}: stamp.size_overrides 必须是对象")


def _validate_report(data: dict[str, Any], path: str) -> None:
    report = data["report"]
    columns = report.get("columns") or []
    if not isinstance(columns, list) or not columns:
        raise ProfileError(f"{path}: report.columns 不能为空")
    for index, column in enumerate(columns):
        if isinstance(column, str):
            continue
        if not isinstance(column, dict) or not column.get("key") or not column.get("label"):
            raise ProfileError(f"{path}: report.columns[{index}] 需要 key 与 label")


def normalized(text: Any) -> str:
    """去掉空白和全角差异，用于表头/别名比较。"""
    return key(fold(text))


def resolve_columns(header: list[Any], profile: dict[str, Any]) -> dict[str, int]:
    """把 profile 里的列别名解析成表头下标。

    先精确匹配，再退化为包含匹配；同一列多个别名时取最先命中的那个。
    """
    normalized_header = [normalized(cell) for cell in header]
    aliases: dict[str, list[str]] = profile["excel"]["columns"]
    mapping: dict[str, int] = {}

    for field, names in aliases.items():
        candidates = [normalized(name) for name in names]
        index = next(
            (i for i, cell in enumerate(normalized_header) if cell in candidates),
            None,
        )
        if index is None:
            index = next(
                (
                    i
                    for i, cell in enumerate(normalized_header)
                    if cell and any(name and name in cell for name in candidates)
                ),
                None,
            )
        if index is not None:
            mapping[field] = index

    missing = [field for field in profile["excel"]["required"] if field not in mapping]
    if missing:
        raise ProfileError(
            "Excel 表头缺少必需列: "
            + "、".join(missing)
            + "；请检查清单格式或 profile.excel.columns 的别名配置"
        )
    return mapping
