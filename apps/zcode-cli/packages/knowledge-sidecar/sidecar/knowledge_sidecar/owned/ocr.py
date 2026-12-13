"""图片 / 扫描件 OCR（2026-12-13）。

## 为什么不做「单独的 OCR 模型」选择

Reactor 的对话模型已经由 Host 下发（`settings.get_model_spec()`），其中带视觉
能力的模型可以直接走 OpenAI 兼容的 `image_url` 消息。再让用户选一遍 provider
和模型，只会多一套凭据与失效点。所以这里**自动复用当前对话模型**：

- 全局开关 `knowledge.owned.ocr_enabled` 打开后生效；
- 图片文件（png/jpg/jpeg/webp/bmp/tif）整张开给视觉模型；
- 普通 PDF 先走文本提取，提取不到文字（扫描件）时按页渲染再识别；
- 模型不支持图片输入时，调用会失败并回落到原来的「无文本」错误，不会把文档标成失败。

## 依赖

PDF 渲染依赖 `pypdfium2` + `Pillow`（随 office-engines 打包）。缺依赖时
`can_render_pdf()` 返回 False，只做图片 OCR。
"""

from __future__ import annotations

import base64
import io
import logging
import mimetypes
from pathlib import Path

logger = logging.getLogger(__name__)

IMAGE_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".bmp",
    ".gif",
    ".tif",
    ".tiff",
}

# 一次最多识别多少页，避免一个 300 页扫描件把模型额度打光。
MAX_PDF_PAGES = 20
# 渲染倍率：2 ≈ 144 DPI，文字够清楚又不会让图片过大。
PDF_RENDER_SCALE = 2

_PROMPT = (
    "你是 OCR 文字识别引擎。逐行转录图片里的全部文字，保留原有的段落、标题、"
    "列表和表格结构（表格输出成 Markdown）。不要翻译、不要解释、不要总结。"
    "如果图片里没有文字，只返回空字符串。"
)


class OcrError(RuntimeError):
    pass


def enabled() -> bool:
    from knowledge_sidecar.owned import settings as owned_settings

    return owned_settings.get_ocr_enabled()


def is_image(path: str | Path) -> bool:
    return Path(path).suffix.lower() in IMAGE_EXTENSIONS


def can_render_pdf() -> bool:
    try:
        import pypdfium2  # noqa: F401
        from PIL import Image  # noqa: F401

        return True
    except Exception:
        return False


def can_ocr(path: str | Path) -> bool:
    p = Path(path)
    if is_image(p):
        return True
    return p.suffix.lower() == ".pdf" and can_render_pdf()


def _mime_for(path: Path) -> str:
    guessed = mimetypes.guess_type(str(path))[0]
    if guessed and guessed.startswith("image/"):
        return guessed
    ext = path.suffix.lower()
    if ext in (".jpg", ".jpeg"):
        return "image/jpeg"
    if ext == ".png":
        return "image/png"
    if ext == ".webp":
        return "image/webp"
    return "image/png"


def _vision_text(data: bytes, mime: str) -> str:
    """把一张图交给视觉模型，返回识别出的文字。

    模型来源：全局设置里指定的 OCR 视觉模型；没指定就跟随当前对话模型。
    """
    from knowledge_sidecar.owned import chat_invoke
    from knowledge_sidecar.owned import settings as owned_settings

    spec = owned_settings.get_ocr_model_spec()
    if not chat_invoke.available(model_spec=spec):
        raise OcrError("NO_VISION_MODEL", "没有可用的对话模型，无法识别图片")
    b64 = base64.b64encode(data).decode("ascii")
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": _PROMPT},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime};base64,{b64}"},
                },
            ],
        }
    ]
    try:
        text = chat_invoke.complete(
            messages,
            temperature=0.0,
            max_tokens=4000,
            timeout=180.0,
            model_spec=spec,
        )
    except Exception as exc:  # ChatInvokeError / 网络错误统一收敛
        raise OcrError("VISION_CALL_FAILED", str(exc)) from exc
    return (text or "").strip()


def ocr_image_file(path: str | Path) -> str:
    p = Path(path)
    data = p.read_bytes()
    if not data:
        return ""
    return _vision_text(data, _mime_for(p))


def ocr_pdf(path: str | Path, *, max_pages: int = MAX_PDF_PAGES) -> str:
    """按页渲染 PDF 再识别；只用于文本层缺失的扫描件。"""
    try:
        import pypdfium2 as pdfium
    except Exception as exc:
        raise OcrError("PDF_RENDER_UNAVAILABLE", "当前环境缺少 pypdfium2，无法渲染扫描件") from exc

    p = Path(path)
    texts: list[str] = []
    doc = pdfium.PdfDocument(str(p))
    try:
        total = len(doc)
        for index in range(min(total, max_pages)):
            page = doc[index]
            bitmap = page.render(scale=PDF_RENDER_SCALE)
            image = bitmap.to_pil()
            buf = io.BytesIO()
            image.save(buf, format="PNG")
            page_text = _vision_text(buf.getvalue(), "image/png")
            if page_text:
                texts.append(f"<!-- page {index + 1} -->\n{page_text}")
    finally:
        try:
            doc.close()
        except Exception:
            pass
    text = "\n\n".join(texts).strip()
    # 页数上限是省钱用的，但静默截断会让用户以为整份扫描件都进了索引。
    # 把截断事实写进正文，检索结果和阅读页都能看到。
    if total > max_pages:
        text = (
            f"{text}\n\n> 本文件共 {total} 页，OCR 只识别了前 {max_pages} 页"
            f"（单文件识别页数上限）。如需完整内容，请拆分后重新导入。"
        ).strip()
    return text


def ocr_path(path: str | Path) -> str:
    p = Path(path)
    if is_image(p):
        return ocr_image_file(p)
    if p.suffix.lower() == ".pdf":
        return ocr_pdf(p)
    return ""


__all__ = [
    "IMAGE_EXTENSIONS",
    "OcrError",
    "can_ocr",
    "can_render_pdf",
    "enabled",
    "is_image",
    "ocr_image_file",
    "ocr_path",
    "ocr_pdf",
]
