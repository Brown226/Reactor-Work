"""从一份已签参照 PDF 反推签字框与签名位坐标，生成 profile 片段。

换图签模板时不用再手工量坐标：拿原工具（或本插件）盖过章的 PDF 当参照即可。
"""

from __future__ import annotations

import copy
import json
import os
from typing import Any

from .pdfcompat import module as pdf_module, text_length
from .sheet_size import SheetDetectError, detect

PT_PER_MM = 72.0 / 25.4
MM_PER_PT = 25.4 / 72.0


class CalibrateError(RuntimeError):
    pass


def _find_green_rect(page: Any, cfg: dict[str, Any]) -> Any:
    target = tuple(cfg.get("color", [0.0, 0.8, 0.0]))
    width = float(cfg.get("line_width_pt", 1.5))
    page_w, page_h = page.rect.width, page.rect.height
    best = None
    best_area = 0.0
    for drawing in page.get_drawings():
        color = drawing.get("color")
        if not color or len(color) < 3:
            continue
        if abs(color[0] - target[0]) > 0.05 or abs(color[1] - target[1]) > 0.1 or abs(color[2] - target[2]) > 0.05:
            continue
        rect = drawing["rect"]
        if rect.width < 100 or rect.height < 80:
            continue
        if rect.x1 < page_w * 0.7 or rect.y1 < page_h * 0.7:
            continue
        area = rect.width * rect.height
        if area > best_area:
            best, best_area = rect, area
    if best is None:
        raise CalibrateError("参照 PDF 里没有找到绿色签字框；请换一份已盖章的 PDF")
    return best


def _label_words(page: Any, labels: list[str], rect: Any) -> list[dict[str, Any]]:
    words = page.get_text("words")
    found: list[dict[str, Any]] = []
    for label in labels:
        candidates = [
            word
            for word in words
            if word[4] == label
            and word[0] >= rect.x0 - 20
            and word[2] <= rect.x1 + 40
            and word[1] >= rect.y0 - 20
            and word[3] <= rect.y1 + 20
        ]
        if not candidates:
            found.append({"text": label, "x0": None, "y1": None})
            continue
        word = max(candidates, key=lambda item: (item[0], item[3]))
        found.append({"text": label, "x0": float(word[0]), "y1": float(word[3])})
    return found


def calibrate(
    reference_pdf: str,
    profile: dict[str, Any],
    *,
    sheet_code: str | None = None,
    page_index: int = 0,
) -> dict[str, Any]:
    if not os.path.isfile(reference_pdf):
        raise CalibrateError(f"参照 PDF 不存在: {reference_pdf}")

    try:
        info = detect(reference_pdf, profile, page_index=page_index)
    except SheetDetectError as exc:
        raise CalibrateError(f"参照 PDF 图幅读取失败: {exc}") from exc
    if not info:
        raise CalibrateError("参照 PDF 图幅未识别，无法计算边距")

    if sheet_code:
        info = {**info, "code": sheet_code}
    if not info.get("code"):
        raise CalibrateError(
            f"参照 PDF 图幅未识别（{info['source_width_mm']}×{info['source_height_mm']}mm）；"
            "可加 --sheet A0 指定"
        )

    margin_x = float(info.get("margin_x_mm") or 0)
    margin_y = float(info.get("margin_y_mm") or 0)

    pymupdf = pdf_module()
    with pymupdf.open(reference_pdf) as doc:
        page = doc[page_index]
        cfg = profile["stamp"]
        rect = _find_green_rect(page, cfg)
        labels = list(cfg.get("labels") or [])
        words = _label_words(page, labels, rect)

    page_w_mm = info["source_width_mm"]
    page_h_mm = info["source_height_mm"]

    box = {
        "right_inset_mm": round(page_w_mm - margin_x - rect.x1 * MM_PER_PT, 2),
        "bottom_offset_mm": round(page_h_mm - margin_y - rect.y1 * MM_PER_PT, 2),
        "width_mm": round((rect.x1 - rect.x0) * MM_PER_PT, 2),
        "height_mm": round((rect.y1 - rect.y0) * MM_PER_PT, 2),
    }

    font = str(cfg.get("font", "china-s"))
    font_size = float(cfg.get("font_size_pt", 7.5))
    widths = {item["text"]: text_length(item["text"], font, font_size) for item in words}
    max_width = max(widths.values()) if widths else 30.0
    base_candidates = [
        item["x0"] * MM_PER_PT for item in words if item["x0"] is not None and widths.get(item["text"]) == max_width
    ]
    if base_candidates and all(item["y1"] is not None for item in words):
        x_right_inset = round(page_w_mm - margin_x - min(base_candidates), 2)
        offsets = [
            round(page_h_mm - margin_y - float(item["y1"]) * MM_PER_PT, 2) for item in words
        ]
        layout = {
            "x_right_inset_mm": x_right_inset,
            "column_width_pt": round(max_width, 1),
            "bottom_offsets_mm": offsets,
            "baseline_shift_mm": 0,
        }
        missing_labels = [item["text"] for item in words if item["x0"] is None]
    else:
        layout = dict(cfg.get("labels_layout") or {})
        missing_labels = [item["text"] for item in words if item["x0"] is None]

    patch = {"stamp": {"box": box, "labels_layout": layout}}
    base_box = cfg.get("box") or {}
    base_layout = cfg.get("labels_layout") or {}
    diff = {
        "box": {
            field: round(float(box[field]) - float(base_box.get(field, 0)), 2) for field in box
        },
        "labels_layout": {
            "x_right_inset_mm": round(
                float(layout.get("x_right_inset_mm", 0)) - float(base_layout.get("x_right_inset_mm", 0)), 2
            ),
            "column_width_pt": round(
                float(layout.get("column_width_pt", 0)) - float(base_layout.get("column_width_pt", 0)), 2
            ),
        },
    }

    return {
        "reference": os.path.abspath(reference_pdf),
        "sheet": {
            "code": info["code"],
            "width_mm": page_w_mm,
            "height_mm": page_h_mm,
            "margin_x_mm": margin_x,
            "margin_y_mm": margin_y,
        },
        "patch": patch,
        "diff": diff,
        "missing_labels": missing_labels,
    }


def merge_profile(profile: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(profile)
    stamp = merged.setdefault("stamp", {})
    for section, values in patch.get("stamp", {}).items():
        stamp[section] = values
    return merged


def write_profile(path: str, profile: dict[str, Any]) -> str:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(profile, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    return path
