"""PyMuPDF 兼容层。

内网机器上 PyMuPDF 可能是老版本，只暴露 ``fitz``；新版本才有 ``pymupdf``。
这里统一导入，并为 ``get_text_length`` 提供降级估算，避免因版本差异直接崩。
"""

from __future__ import annotations

from typing import Any


class PdfDependencyError(RuntimeError):
    """未安装 PyMuPDF。"""


def module() -> Any:
    try:
        import pymupdf  # type: ignore

        return pymupdf
    except ImportError:
        pass
    try:
        import fitz  # type: ignore

        return fitz
    except ImportError as exc:  # pragma: no cover
        raise PdfDependencyError("未安装 PyMuPDF（pymupdf 或 fitz），请先安装依赖") from exc


def text_length(text: str, fontname: str, fontsize: float) -> float:
    """优先用 PyMuPDF 的真实字体度量，老版本失败时按 CJK 0.75em 估算。"""
    mod = module()
    fn = getattr(mod, "get_text_length", None)
    if fn is not None:
        try:
            return float(fn(text, fontname=fontname, fontsize=fontsize))
        except Exception:
            pass
    return 0.75 * float(fontsize) * len(text)
