"""字段 → 图签属性：拆位、版本累加、专业判定、换行、命名。

这一层是纯函数，不碰文件系统，方便单测与 plan 预演。
"""

from __future__ import annotations

import re
from typing import Any


def wrap_text(text: str, limit: int, brk: str = "\\P") -> str:
    """按字符数换行：优先在空格处断，找不到空格就硬切。中英文都算 1 个字符。"""
    text = (text or "").strip()
    if limit <= 0 or len(text) <= limit:
        return text

    parts: list[str] = []
    start = 0
    while start < len(text):
        end = start + limit
        if end >= len(text):
            parts.append(text[start:])
            break
        space = text.rfind(" ", start, end)
        if space > start:
            parts.append(text[start:space])
            start = space + 1
        else:
            parts.append(text[start:end])
            start = end
    return brk.join(parts)


def _sheet_key(raw: str, sheet_map: dict[str, str]) -> str:
    value = (raw or "").strip()
    for src, dst in sheet_map.items():
        value = value.replace(src, dst)
    return value


def template_name(row: dict[str, str], profile: dict[str, Any]) -> str:
    cfg = profile["template"]
    direction = ""
    column = cfg.get("direction_column", "图纸方向")
    if column and row.get(column, "").strip().upper() == str(cfg.get("direction_value", "H")).upper():
        direction = cfg.get("direction_suffix", "_H")
    return cfg["file"].format(
        工程号=(row.get("工程号", "") or "").strip(),
        图幅=_sheet_key(row.get("图幅", ""), cfg.get("sheet_map", {})),
        方向=direction,
    )


def parse_scale(value: str) -> float:
    """源码 ParseScale：空 → 1；1:50/1/50 取后段；纯数字取数字；都不行 → 1。"""
    text = (value or "").strip()
    if not text:
        return 1.0
    parts = re.split(r"[:/]", text)
    if len(parts) >= 2:
        try:
            number = float(parts[-1].strip())
            return number if number > 0 else 1.0
        except ValueError:
            return 1.0
    try:
        number = float(text)
        return number if number > 0 else 1.0
    except ValueError:
        return 1.0


def discipline_of(drawing_no: str, rules: dict[str, dict[str, str]]) -> dict[str, str]:
    text = (drawing_no or "").upper()
    for token, mapping in rules.items():
        if token.upper() in text:
            return dict(mapping)
    return {}


def build_params(
    row: dict[str, str],
    profile: dict[str, Any],
    *,
    index: int = 1,
    total: int = 1,
) -> tuple[dict[str, str], dict[str, Any]]:
    """一行清单 + 第几张 → 属性字典。返回 (params, 附加信息)。

    与源码一致：paras 是行数据副本，模板按属性 Tag 匹配填入；
    行里多出的字段（图纸状态/方向/张数等）不会被写入图签，仅用于命名。
    """
    cfg = profile["attributes"]
    params: dict[str, str] = dict(row)

    code_cfg = cfg.get("external_code", {})
    code_column = code_cfg.get("column", "外部编码")
    code = row.get(code_column, "")
    width = int(code_cfg.get("width", 19))
    for i in range(width):
        tag = str(code_cfg.get("tag", "T{i}")).format(i=i + 1)
        params[tag] = code[i] if i < len(code) else ""

    count_cfg = cfg.get("sheet_count", {})
    if count_cfg:
        params[str(count_cfg.get("total", "共几张"))] = str(total)
        params[str(count_cfg.get("index", "第几张"))] = str(index)

    rev_cfg = cfg.get("revision", {})
    tags = list(rev_cfg.get("tags", []))
    revision = (row.get(rev_cfg.get("column", "版本"), "") or "").strip().upper()
    rev_overflow = False
    if tags and revision:
        head = revision[0]
        if "A" <= head <= "Z":
            depth = ord(head) - ord("A")
            rev_overflow = depth >= len(tags)
            for i, tag in enumerate(tags):
                params[tag] = chr(ord("A") + i) if i <= depth else ""

    disc_cfg = cfg.get("discipline", {})
    discipline = discipline_of(row.get(disc_cfg.get("column", "图号"), ""), disc_cfg.get("rules", {}))
    params.update(discipline)

    wrap_cfg = profile["text"].get("wrap", {})
    brk = profile["text"].get("break", "\\P")
    for column, limit in wrap_cfg.items():
        if column in params:
            params[column] = wrap_text(params[column], int(limit), brk)

    info = {
        "revision": revision,
        "revision_overflow": rev_overflow,
        "discipline": discipline.get("专业", ""),
        "scale": parse_scale(row.get(cfg.get("scale", {}).get("column", "比例"), "")),
        "code_length": len(code),
        "params": len(params),
    }
    return params, info


def output_stem(row: dict[str, str], profile: dict[str, Any], *, index: int, total: int) -> str:
    cfg = profile["output"]
    template = cfg["filename_multi"] if total > 1 else cfg["filename"]
    values = dict(row)
    values["index"] = str(index)
    values["total"] = str(total)

    def repl(match: re.Match[str]) -> str:
        key = match.group(1)
        if key == " ":
            return " "
        return values.get(key, "")

    stem = re.sub(r"\{([^{}]*)\}", repl, template)
    stem = re.sub(r"\s+", " ", stem).strip()
    return _sanitize(stem)


def _sanitize(name: str) -> str:
    for ch in '\\/:*?"<>|\r\n\t':
        name = name.replace(ch, "_")
    name = name.strip().strip(".")
    return name[:150] if len(name) > 150 else name