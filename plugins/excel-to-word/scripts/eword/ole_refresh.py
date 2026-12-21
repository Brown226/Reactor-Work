"""可选：用本机 Word COM 打开生成后的 docx，刷新域并保存。

说明：主流程不依赖 Office。页面/域在生成时已直接写入 XML；只有部分模板的
OLE 预览缓存（EMF）需要 Word 激活后才会刷新，因此作为可选项提供。
"""

from __future__ import annotations

from pathlib import Path


def refresh_ole_cache(docx_path: str | Path) -> tuple[bool, str]:
    path = Path(docx_path).resolve()
    try:
        import pythoncom
        import win32com.client
    except ImportError:
        return False, "缺少 pywin32，跳过 Word 域/OLE 缓存刷新"
    try:
        pythoncom.CoInitialize()
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0
        doc = None
        try:
            doc = word.Documents.Open(str(path), ReadOnly=False)
            try:
                doc.Fields.Update()
            except Exception:
                pass
            doc.Save()
        finally:
            if doc is not None:
                try:
                    doc.Close(False)
                except Exception:
                    pass
            try:
                word.Quit()
            except Exception:
                pass
        return True, "已用 Word 刷新域并保存"
    except Exception as exc:  # pragma: no cover - 依赖本机 Office
        return False, f"Word 刷新失败（不影响生成文件）：{exc}"