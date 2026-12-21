"""Word 文档生成：对齐源程序 WordGenerator.cs 的核心逻辑。

不依赖 Office COM：
1. 读取 docx 模板 ZIP 包，替换正文 / 文本框 / 表格 / 页眉 / 页脚中的
   ``{{字段名}}`` 占位符（支持占位符被拆分到多个 run）；
2. 直接修改 ``word/embeddings/*.xlsx`` 内部 sharedStrings / worksheet inlineStr
   中的占位符，OLE 对象本身（尺寸、位置、ProgID、缓存文件）不动；
3. 输出新 docx，原模板只读不改。

可选刷新 Word 域/OLE 缓存由 ``refresh_ole`` 参数控制（见 ole_refresh.py）。
"""

from __future__ import annotations

import io
import html
import os
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Mapping

from .errors import EwordError

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"

_PLACEHOLDER = re.compile(r"\{\{([^{}]+)\}\}")
_SI_RE = re.compile(r"<si\b[^>]*>([\s\S]*?)</si>")
_T_RE = re.compile(r"<t\b[^>]*>([\s\S]*?)</t>")
_CELL_INLINE_RE = re.compile(r'<c\b[^>]*\bt\s*=\s*"inlineStr"[^>]*>([\s\S]*?)</c>')
_IS_RE = re.compile(r"<is\b[^>]*>[\s\S]*?</is>")

_DOC_PART_RE = re.compile(
    r"^word/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$",
    re.IGNORECASE,
)


def _register_namespaces(xml_bytes: bytes) -> None:
    try:
        text = xml_bytes.decode("utf-8", errors="ignore")
    except Exception:
        return
    for prefix, uri in re.findall(r'xmlns(?::([A-Za-z0-9_]+))?="([^"]+)"', text):
        try:
            if prefix:
                ET.register_namespace(prefix, uri)
            else:
                ET.register_namespace("", uri)
        except ValueError:
            pass


def replace_text_placeholders(text: str, fields: Mapping[str, str]) -> str:
    """把 ``{{字段名}}`` 替换为字段值；未知占位符保持原样。字段名大小写不敏感。"""
    if "{{" not in text:
        return text

    def repl(match: re.Match[str]) -> str:
        key = match.group(1).strip().casefold()
        if key in fields:
            return fields[key]
        return match.group(0)

    return _PLACEHOLDER.sub(repl, text)


def _collect_text_nodes(paragraph: ET.Element) -> list[ET.Element]:
    nodes: list[ET.Element] = []

    def walk(el: ET.Element) -> None:
        for child in list(el):
            if child.tag == W + "p":
                # 嵌套段落（如文本框里的段落）单独处理，避免 outer p 重复处理
                continue
            if child.tag == W + "t":
                nodes.append(child)
            else:
                walk(child)

    walk(paragraph)
    return nodes


def _replace_in_nodes(nodes: list[ET.Element], fields: Mapping[str, str]) -> bool:
    if not nodes:
        return False
    texts = [node.text or "" for node in nodes]
    full = "".join(texts)
    if "{{" not in full:
        return False

    matches: list[tuple[int, int, str]] = []
    for match in _PLACEHOLDER.finditer(full):
        key = match.group(1).strip().casefold()
        if key in fields:
            matches.append((match.start(), match.end(), fields[key]))
    if not matches:
        return False

    owners: list[int] = []
    for idx, text in enumerate(texts):
        owners.extend([idx] * len(text))
    if not owners:
        return False

    tokens: list[list[str]] = [[] for _ in nodes]
    pos = 0
    mi = 0
    length = len(full)
    while pos < length:
        if mi < len(matches) and pos == matches[mi][0]:
            _, end, value = matches[mi]
            owner = owners[pos]
            tokens[owner].append(value)
            pos = max(end, pos + 1)
            mi += 1
        else:
            tokens[owners[pos]].append(full[pos])
            pos += 1

    changed = False
    for node, parts in zip(nodes, tokens):
        new_text = "".join(parts)
        if new_text != (node.text or ""):
            node.text = new_text
            changed = True
        if new_text != new_text.strip() or "  " in new_text:
            node.set(XML_SPACE, "preserve")
    return changed


def replace_placeholders_in_doc_xml(xml_bytes: bytes, fields: Mapping[str, str]) -> bytes:
    """处理单个 Word XML part（document / header / footer / footnotes ...）。"""
    _register_namespaces(xml_bytes)
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        # 非法 XML 不冒险修改，交给 Word 兼容层；原样返回
        return xml_bytes

    changed = False
    for paragraph in root.iter(W + "p"):
        nodes = _collect_text_nodes(paragraph)
        if _replace_in_nodes(nodes, fields):
            changed = True

    if not changed:
        return xml_bytes
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _replace_shared_strings_xml(xml: str, fields: Mapping[str, str]) -> str:
    def replace_si(match: re.Match[str]) -> str:
        content = match.group(1)
        pieces = _T_RE.findall(content)
        if not pieces:
            return match.group(0)
        full_text = html.unescape("".join(pieces))
        if "{{" not in full_text:
            return match.group(0)
        replaced = replace_text_placeholders(full_text, fields)
        if replaced == full_text:
            return match.group(0)
        escaped = html.escape(replaced, quote=False)
        return f'<si><t xml:space="preserve">{escaped}</t></si>'

    xml = _SI_RE.sub(replace_si, xml)
    # 兜底：处理未被 <si> 包裹或占位符被特殊拆分的情况
    return _PLACEHOLDER.sub(
        lambda m: html.escape(fields[m.group(1).strip().casefold()], quote=False)
        if m.group(1).strip().casefold() in fields
        else m.group(0),
        xml,
    )


def _replace_worksheet_inline_xml(xml: str, fields: Mapping[str, str]) -> str:
    def replace_cell(match: re.Match[str]) -> str:
        content = match.group(1)
        pieces = _T_RE.findall(content)
        if not pieces:
            return match.group(0)
        full_text = html.unescape("".join(pieces))
        if "{{" not in full_text:
            return match.group(0)
        replaced = replace_text_placeholders(full_text, fields)
        if replaced == full_text:
            return match.group(0)
        escaped = html.escape(replaced, quote=False)
        new_is = f'<is><t xml:space="preserve">{escaped}</t></is>'
        new_cell = _IS_RE.sub(lambda _m: new_is, match.group(0), count=1)
        return new_cell if new_cell != match.group(0) else match.group(0)

    xml = _CELL_INLINE_RE.sub(replace_cell, xml)
    return _PLACEHOLDER.sub(
        lambda m: html.escape(fields[m.group(1).strip().casefold()], quote=False)
        if m.group(1).strip().casefold() in fields
        else m.group(0),
        xml,
    )


def replace_embedded_xlsx_bytes(xlsx_bytes: bytes, fields: Mapping[str, str]) -> bytes:
    """重写嵌入的 xlsx ZIP 包：只改 sharedStrings 和 worksheet inlineStr。"""
    try:
        source = zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r")
    except zipfile.BadZipFile:
        return xlsx_bytes

    out_buf = io.BytesIO()
    with source, zipfile.ZipFile(out_buf, "w", zipfile.ZIP_DEFLATED) as dest:
        for entry in source.infolist():
            data = source.read(entry.filename)
            name = entry.filename
            lowered = name.lower()
            if lowered == "xl/sharedstrings.xml":
                text = data.decode("utf-8", errors="ignore")
                new_text = _replace_shared_strings_xml(text, fields)
                data = new_text.encode("utf-8")
            elif lowered.startswith("xl/worksheets/sheet") and lowered.endswith(".xml"):
                text = data.decode("utf-8", errors="ignore")
                new_text = _replace_worksheet_inline_xml(text, fields)
                data = new_text.encode("utf-8")
            dest.writestr(entry.filename, data, compress_type=entry.compress_type or zipfile.ZIP_DEFLATED)
    return out_buf.getvalue()


def generate_docx(
    template_path: str | Path,
    output_path: str | Path,
    fields: Mapping[str, str],
    *,
    replace_placeholders: bool = True,
    replace_embedded_excel: bool = True,
) -> dict[str, Any]:
    """基于模板生成一个 docx，返回简单统计。"""
    template = Path(template_path)
    output = Path(output_path)
    if not template.is_file():
        raise EwordError(f"Word 模板不存在: {template}", code="TEMPLATE_MISSING")
    if template.suffix.lower() != ".docx":
        raise EwordError("仅支持 .docx 模板", code="TEMPLATE_UNSUPPORTED")
    output.parent.mkdir(parents=True, exist_ok=True)

    try:
        source = zipfile.ZipFile(template, "r")
    except zipfile.BadZipFile as exc:
        raise EwordError(f"Word 模板不是合法 docx: {template}", code="TEMPLATE_INVALID") from exc

    tmp_path = output.with_name(output.name + ".tmp")
    parts_changed = 0
    embedded_changed = 0
    embedded_total = 0

    try:
        with source, zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as dest:
            for entry in source.infolist():
                data = source.read(entry.filename)
                name = entry.filename
                if entry.is_dir():
                    continue
                if replace_placeholders and _DOC_PART_RE.match(name):
                    new_data = replace_placeholders_in_doc_xml(data, fields)
                    if new_data != data:
                        parts_changed += 1
                    data = new_data
                elif replace_embedded_excel and name.lower().startswith("word/embeddings/") and name.lower().endswith(".xlsx"):
                    embedded_total += 1
                    new_data = replace_embedded_xlsx_bytes(data, fields)
                    if new_data != data:
                        embedded_changed += 1
                    data = new_data
                dest.writestr(entry.filename, data, compress_type=entry.compress_type or zipfile.ZIP_DEFLATED)
        os.replace(tmp_path, output)
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass

    return {
        "parts_changed": parts_changed,
        "embedded_total": embedded_total,
        "embedded_changed": embedded_changed,
    }


def list_placeholders(template_path: str | Path) -> list[str]:
    """列出模板正文/页眉页脚与嵌入 Excel 中出现的占位符（用于体检）。"""
    template = Path(template_path)
    found: set[str] = set()
    if not template.is_file():
        return []
    with zipfile.ZipFile(template, "r") as zf:
        for name in zf.namelist():
            if _DOC_PART_RE.match(name) or (
                name.lower().startswith("word/embeddings/") and name.lower().endswith(".xlsx")
            ):
                data = zf.read(name)
                if name.lower().endswith(".xlsx"):
                    try:
                        nested = zipfile.ZipFile(io.BytesIO(data), "r")
                    except zipfile.BadZipFile:
                        continue
                    with nested:
                        for n in nested.namelist():
                            if n.lower() in ("xl/sharedstrings.xml",) or (
                                n.lower().startswith("xl/worksheets/sheet") and n.lower().endswith(".xml")
                            ):
                                text = html.unescape(nested.read(n).decode("utf-8", errors="ignore"))
                                for m in _PLACEHOLDER.finditer(text):
                                    found.add(m.group(1).strip())
                else:
                    text = html.unescape(data.decode("utf-8", errors="ignore"))
                    for m in _PLACEHOLDER.finditer(text):
                        found.add(m.group(1).strip())
    return sorted(found)