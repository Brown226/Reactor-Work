"""图幅识别：把 PDF 页面尺寸还原成图幅代号（含加长图）。

判定方式不是硬编码某一份图纸的尺寸，而是：
  1. 取页面 MediaBox/CropBox（考虑 /Rotate）；
  2. 对每个基本图幅（A0–A4，横竖两种朝向）叠加加长档位；
  3. 用"四周出图边距"反推：边距必须落在 profile 允许区间且两边对称。
因此 A0 与 A0+1/4 能区分，带 15–20mm 出图白边的 PDF 也能认。
"""

from __future__ import annotations

import os
from typing import Any, Optional

from .pdfcompat import PdfDependencyError, module as pdf_module

MM_PER_PT = 25.4 / 72.0


class SheetDetectError(RuntimeError):
    """PDF 打不开、加密或没有页面。"""

    def __init__(self, message: str, code: str = "PDF_UNREADABLE") -> None:
        super().__init__(message)
        self.code = code


def _candidates(profile: dict[str, Any]) -> list[dict[str, Any]]:
    sheet = profile["sheet"]
    base: dict[str, list[float]] = sheet["base_sizes"]
    ext = sheet.get("extension", {})
    enabled = bool(ext.get("enabled", True))
    max_steps = int(ext.get("max_steps", 3)) if enabled else 0
    ratio = float(ext.get("step_ratio", 0.25))
    label_tpl = ext.get("label", "+{n}/4")

    out: list[dict[str, Any]] = []
    for name, dims in base.items():
        long_edge, short_edge = max(dims), min(dims)
        for width, height in ((long_edge, short_edge), (short_edge, long_edge)):
            step = max(width, height) * ratio
            for n in range(max_steps + 1):
                w = width + step * n if width >= height else width
                h = height + step * n if height > width else height
                label = name if n == 0 else name + label_tpl.format(n=n)
                out.append(
                    {
                        "code": label,
                        "width_mm": w,
                        "height_mm": h,
                        "step": n,
                        "orientation": "landscape" if w >= h else "portrait",
                    }
                )
    return out


def candidates(profile: dict[str, Any]) -> list[dict[str, Any]]:
    """公开的图幅候选表，供 doctor/calibrate 复用。"""
    return _candidates(profile)


def classify(width_mm: float, height_mm: float, profile: dict[str, Any]) -> Optional[dict[str, Any]]:
    """把物理尺寸归类为图幅；找不到合理匹配时返回 None。"""
    margin_cfg = profile["sheet"].get("margin", {})
    min_margin = float(margin_cfg.get("min_mm", 0))
    max_margin = float(margin_cfg.get("max_mm", 40))
    tolerance = float(margin_cfg.get("symmetry_tolerance_mm", 2.5))
    # PDF 尺寸常有 ±0.1mm 的取整误差，允许略小于 0 的边距
    negative = float(margin_cfg.get("negative_tolerance_mm", 0.5))

    best: Optional[dict[str, Any]] = None
    best_score: Optional[tuple[float, float, int]] = None

    for item in _candidates(profile):
        margin_x = (width_mm - item["width_mm"]) / 2
        margin_y = (height_mm - item["height_mm"]) / 2
        if not (min_margin - negative <= margin_x <= max_margin):
            continue
        if not (min_margin - negative <= margin_y <= max_margin):
            continue
        symmetry = abs(margin_x - margin_y)
        if symmetry > tolerance:
            continue
        margin_x = max(0.0, margin_x)
        margin_y = max(0.0, margin_y)
        score = (round(symmetry, 2), round(margin_x + margin_y, 2), item["step"])
        if best_score is None or score < best_score:
            best_score = score
            best = {
                **item,
                "source_width_mm": round(width_mm, 1),
                "source_height_mm": round(height_mm, 1),
                "margin_x_mm": round(margin_x, 2),
                "margin_y_mm": round(margin_y, 2),
            }

    return best


def dimensions_for_code(code: str, profile: dict[str, Any]) -> Optional[dict[str, Any]]:
    for item in _candidates(profile):
        if item["code"] == code:
            return item
    return None


def nearest(width_mm: float, height_mm: float, profile: dict[str, Any]) -> dict[str, Any]:
    """未识别时给出最接近的图幅和偏差，便于向用户解释原因。"""
    scored = []
    for item in _candidates(profile):
        dw = width_mm - item["width_mm"]
        dh = height_mm - item["height_mm"]
        scored.append(
            {
                "code": item["code"],
                "width_delta_mm": round(dw, 1),
                "height_delta_mm": round(dh, 1),
                "distance_mm": round(abs(dw) + abs(dh), 1),
            }
        )
    return min(scored, key=lambda item: item["distance_mm"])


def _page_geometry(page: Any) -> dict[str, Any]:
    return {
        "rotation": int(page.rotation),
        "cropbox_mm": [
            round(float(page.cropbox.width) * MM_PER_PT, 1),
            round(float(page.cropbox.height) * MM_PER_PT, 1),
        ],
        "mediabox_mm": [
            round(float(page.mediabox.width) * MM_PER_PT, 1),
            round(float(page.mediabox.height) * MM_PER_PT, 1),
        ],
    }


def detect(
    pdf_path: str,
    profile: dict[str, Any],
    page_index: int = 0,
) -> Optional[dict[str, Any]]:
    """读取 PDF 指定页尺寸并归类；无法识别返回带尺寸的 dict。"""
    try:
        pymupdf = pdf_module()
    except PdfDependencyError as exc:
        raise SheetDetectError(str(exc), "DEPENDENCY_MISSING") from exc

    if not os.path.isfile(pdf_path):
        raise SheetDetectError(f"文件不存在: {pdf_path}", "FILE_NOT_FOUND")

    try:
        with pymupdf.open(pdf_path) as doc:
            if doc.needs_pass:
                raise SheetDetectError(f"PDF 已加密，需要密码: {pdf_path}", "PDF_ENCRYPTED")
            if doc.page_count == 0:
                raise SheetDetectError(f"PDF 没有页面: {pdf_path}", "PDF_EMPTY")
            if not (0 <= page_index < doc.page_count):
                raise SheetDetectError(
                    f"页号 {page_index} 超出范围（共 {doc.page_count} 页）: {pdf_path}",
                    "PAGE_OUT_OF_RANGE",
                )
            page = doc[page_index]
            width_mm = page.rect.width * MM_PER_PT
            height_mm = page.rect.height * MM_PER_PT
            geometry = _page_geometry(page)
            page_count = doc.page_count
    except SheetDetectError:
        raise
    except Exception as exc:  # pragma: no cover - 损坏文件
        raise SheetDetectError(f"无法读取 PDF 尺寸: {pdf_path}: {exc}", "PDF_UNREADABLE") from exc

    result = classify(width_mm, height_mm, profile)
    base = {
        "pdf_path": os.path.abspath(pdf_path),
        "page_index": page_index,
        "page_count": page_count,
        "source_width_mm": round(width_mm, 1),
        "source_height_mm": round(height_mm, 1),
        **geometry,
    }
    if result:
        return {**base, **result}

    return {
        **base,
        "code": None,
        "margin_x_mm": None,
        "margin_y_mm": None,
        "nearest": nearest(width_mm, height_mm, profile),
    }
