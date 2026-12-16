"""签字位叠加：在图签区画绿色签字框并排六个签名位。"""

from __future__ import annotations

import os
from typing import Any

from .pdfcompat import PdfDependencyError, module as pdf_module, text_length

MM_PER_PT = 25.4 / 72.0
PT_PER_MM = 72.0 / 25.4


class StampError(RuntimeError):
    """签字 PDF 生成失败。"""

    def __init__(self, message: str, code: str = "STAMP_FAILED") -> None:
        super().__init__(message)
        self.code = code


def _merge(base: dict[str, Any], override: dict[str, Any] | None) -> dict[str, Any]:
    merged = dict(base)
    if override:
        merged.update(override)
    return merged


def _geometry(
    page_w_pt: float,
    page_h_pt: float,
    margin_x: float,
    margin_y: float,
    box: dict[str, Any],
    layout: dict[str, Any],
    cfg: dict[str, Any],
) -> dict[str, Any]:
    right = page_w_pt - (margin_x + float(box["right_inset_mm"])) * PT_PER_MM
    left = right - float(box["width_mm"]) * PT_PER_MM
    bottom = page_h_pt - (margin_y + float(box["bottom_offset_mm"])) * PT_PER_MM
    top = bottom - float(box["height_mm"]) * PT_PER_MM

    x = page_w_pt - (margin_x + float(layout["x_right_inset_mm"])) * PT_PER_MM
    column_width = float(layout.get("column_width_pt", 30))
    shift = float(layout.get("baseline_shift_mm", 0.0))
    font = str(cfg.get("font", "china-s"))
    font_size = float(cfg.get("font_size_pt", 7.5))

    labels = []
    for label, offset in zip(cfg.get("labels", []), layout.get("bottom_offsets_mm", [])):
        baseline = page_h_pt - (margin_y + float(offset)) * PT_PER_MM + shift * PT_PER_MM
        width = text_length(label, font, font_size)
        labels.append(
            {
                "text": label,
                "x": x + max(0.0, (column_width - width) / 2),
                "baseline": baseline,
                "width": width,
            }
        )

    return {
        "rect": (left, top, right, bottom),
        "labels": labels,
        "font": font,
        "font_size": font_size,
    }


def _has_stamp(page: Any, cfg: dict[str, Any], box: dict[str, Any], layout: dict[str, Any], sheet: dict[str, Any]) -> bool:
    """按签名位的精确坐标判断页面是否已经盖过章，避免重跑叠第二层框。"""
    labels = cfg.get("labels") or []
    if not labels:
        return False
    margin_x = float(sheet.get("margin_x_mm", 0))
    margin_y = float(sheet.get("margin_y_mm", 0))
    geo = _geometry(page.rect.width, page.rect.height, margin_x, margin_y, box, layout, cfg)
    expected = geo["labels"]

    words = page.get_text("words")
    matched = 0
    for item in expected:
        for word in words:
            if word[4] != item["text"]:
                continue
            x0, y1 = float(word[0]), float(word[3])
            if abs(x0 - item["x"]) <= 5.0 and abs(y1 - item["baseline"]) <= 4.0:
                matched += 1
                break
    return matched >= max(2, len(labels) // 2)


def stamp_pdf(
    src: str,
    dst: str,
    profile: dict[str, Any],
    sheet: dict[str, Any],
    *,
    force: bool = False,
) -> dict[str, Any]:
    """在 src 的签字区叠加签字框，输出 dst。

    返回 {"stamped": bool, "reason": str, "path": str}；已盖过章且 force=False 时跳过。
    """
    try:
        pymupdf = pdf_module()
    except PdfDependencyError as exc:
        raise StampError(str(exc), "DEPENDENCY_MISSING") from exc

    if os.path.abspath(src) == os.path.abspath(dst):
        raise StampError("输出文件不能覆盖源 PDF", "OUTPUT_IS_SOURCE")

    cfg = profile["stamp"]
    code = sheet.get("code") or ""
    override = (cfg.get("size_overrides") or {}).get(code, {})
    box = _merge(cfg.get("box", {}), override.get("box"))
    layout = _merge(cfg.get("labels_layout", {}), override.get("labels_layout"))

    try:
        doc = pymupdf.open(src)
    except Exception as exc:  # pragma: no cover
        raise StampError(f"打不开 PDF: {src}: {exc}", "PDF_UNREADABLE") from exc

    tmp = f"{dst}.tmp-{os.getpid()}"
    try:
        if doc.needs_pass:
            raise StampError(f"PDF 已加密，无法写入: {src}", "PDF_ENCRYPTED")

        pages = list(range(doc.page_count)) if cfg.get("pages") == "all" else [0]
        if not pages:
            raise StampError(f"PDF 没有页面: {src}", "PDF_EMPTY")

        if not force:
            for page_index in pages:
                page = doc[page_index]
                if _has_stamp(page, cfg, box, layout, sheet):
                    return {"stamped": False, "reason": "already_stamped", "path": dst}

        for page_index in pages:
            page = doc[page_index]
            margin_x = float(sheet.get("margin_x_mm", 0))
            margin_y = float(sheet.get("margin_y_mm", 0))
            geo = _geometry(page.rect.width, page.rect.height, margin_x, margin_y, box, layout, cfg)
            left, top, right, bottom = geo["rect"]

            if left < -1 or top < -1 or right > page.rect.width + 1 or bottom > page.rect.height + 1:
                raise StampError(
                    f"签字框超出页面范围：{page_index + 1} 页 "
                    f"[{left:.1f},{top:.1f},{right:.1f},{bottom:.1f}]",
                    "STAMP_OUT_OF_BOUNDS",
                )

            page.draw_rect(
                pymupdf.Rect(left, top, right, bottom),
                color=tuple(cfg.get("color", [0.0, 0.8, 0.0])),
                width=float(cfg.get("line_width_pt", 1.5)),
                overlay=True,
            )

            for item in geo["labels"]:
                page.insert_text(
                    (item["x"], item["baseline"]),
                    item["text"],
                    fontsize=geo["font_size"],
                    fontname=geo["font"],
                    color=tuple(cfg.get("text_color", [0.0, 0.0, 0.0])),
                    overlay=True,
                )

        os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
        try:
            doc.save(tmp, garbage=3, deflate=True)
            doc.close()
            os.replace(tmp, dst)
        except Exception as exc:
            raise StampError(
                f"写入签字 PDF 失败（文件可能被占用）: {dst}: {exc}",
                "STAMP_WRITE_FAILED",
            ) from exc
        return {"stamped": True, "reason": "ok", "path": dst}
    finally:
        try:
            doc.close()
        except Exception:
            pass
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass
