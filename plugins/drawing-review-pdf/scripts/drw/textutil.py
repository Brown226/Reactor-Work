"""文本归一、文件名匹配与图幅代号归一。

施工图文件名里常见全角括号、全角短横、空格、大小写差异；这里统一折叠，
再用"精确名 > 主干名 > 图号边界 > 图号子串"四级打分匹配，避免 -001 误中 -0010。
"""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path
from typing import Any

_DASHES = "‐‑‒–—―−"
_WS = re.compile(r"\s+")


def fold(text: Any) -> str:
    """NFKC + 小写 + 短横统一 + 空白折叠，保留分隔符用于边界匹配。"""
    value = unicodedata.normalize("NFKC", str(text or ""))
    value = value.casefold()
    for dash in _DASHES:
        value = value.replace(dash, "-")
    value = value.replace("\u3000", " ")
    value = _WS.sub(" ", value).strip()
    return value


def key(text: Any) -> str:
    """更激进的键：去掉所有空白，仅用于"同名"判断。"""
    return fold(text).replace(" ", "")


def stem_key(name: Any) -> str:
    value = fold(name)
    if value.endswith(".pdf"):
        value = value[:-4]
    return value.replace(" ", "")


def token_boundary(name: Any, token: Any) -> bool:
    """图号按词边界出现，避免 001 命中 0010。"""
    folded = fold(name)
    needle = fold(token)
    if not needle:
        return False
    pattern = r"(?<![0-9a-z])" + re.escape(needle) + r"(?![0-9a-z])"
    return re.search(pattern, folded) is not None


def token_substring(name: Any, token: Any) -> bool:
    """子串兜底，但拒绝"图号后紧跟数字"的情况（001 不能吃 0010）。"""
    folded = fold(name)
    needle = fold(token)
    if not needle:
        return False
    pattern = r"(?<![0-9a-z])" + re.escape(needle) + r"(?![0-9a-z])"
    return re.search(pattern, folded) is not None


def sheet_code(value: Any, profile: dict[str, Any]) -> str:
    """把 A0加长1/4 / A0+1/4 / A0＋1／4 统一成 profile 的代号。"""
    raw = unicodedata.normalize("NFKC", str(value or "")).upper()
    raw = re.sub(r"\s+", "", raw)
    aliases = profile.get("sheet", {}).get("aliases", {})
    for alias, target in aliases.items():
        if key(alias) == key(raw):
            return str(target)
    raw = raw.replace("加长", "+").replace("延长", "+")
    raw = raw.replace("＋", "+").replace("／", "/")
    return raw


def match_pdf(
    pdfs: list[Path],
    expected_name: str,
    drawing_no: str,
) -> dict[str, Any]:
    """在 PDF 列表里找目标文件，返回 path / mode / score / candidates。

    mode:
      exact         文件名完全一致（归一后）
      stem          去扩展名后一致
      token_boundary 图号按词边界命中
      token_substring 图号作为子串命中
      none          没找到
      ambiguous     同一分数有多个候选，需人工确认
    """
    expected_key = key(expected_name)
    expected_stem = stem_key(expected_name)
    hits: list[tuple[int, str, Path]] = []

    for path in pdfs:
        if key(path.name) == expected_key:
            hits.append((100, "exact", path))
            continue
        if stem_key(path.name) == expected_stem:
            hits.append((96, "stem", path))
            continue
        if drawing_no and token_boundary(path.name, drawing_no):
            hits.append((90, "token_boundary", path))
            continue
        if drawing_no and token_substring(path.name, drawing_no):
            hits.append((70, "token_substring", path))

    if not hits:
        return {"path": None, "mode": "none", "score": 0, "candidates": []}

    best_score = max(h[0] for h in hits)
    best = [h for h in hits if h[0] == best_score]
    best.sort(key=lambda h: (len(h[2].name), str(h[2]).lower()))

    if len(best) > 1:
        return {
            "path": best[0][2],
            "mode": f"{best[0][1]}|ambiguous",
            "score": best_score,
            "candidates": [str(h[2]) for h in best],
        }

    return {
        "path": best[0][2],
        "mode": best[0][1],
        "score": best_score,
        "candidates": [],
    }
