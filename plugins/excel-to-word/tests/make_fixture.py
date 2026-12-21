"""生成 ExcelToWord 插件测试样例（Excel 清单 + 带 OLE 嵌入 Excel 的 docx 模板）。"""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from docx import Document
from openpyxl import Workbook


HEADERS = [
    "工程号",
    "系统号",
    "系统名称",
    "英文系统名称",
    "专业",
    "子项号",
    "子项名称",
    "外部编码",
    "图号",
    "内部编码",
    "图名",
    "英文图名",
    "版本",
    "图纸状态",
]

ROWS = [
    ["1818", "5NE", "5NE 系统", "5NE System", "仪控", "5NE", "5NE 电缆托盘",
     "PC5NE521101B25B43SD", "18185NE5YKS01-001", "INT-001", "5NE +8.50m 电缆主托盘剖面图（一）",
     "Main Cable Tray Sections Drawing (1)", "B", "CFC"],
    ["1818", "5NE", "5NE 系统", "5NE System", "工艺", "5NE", "5NE 电缆托盘",
     "PC5NE521102B25B43SD", "18185NE5YKS01-002", "INT-002", "5NE +8.50m 电缆主托盘剖面图（二）",
     "Main Cable Tray Sections Drawing (2)", "A", "CFC"],
]


def make_xlsx(path: Path) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "清单"
    ws.append(HEADERS)
    for row in ROWS:
        ws.append(row)
    ws.append([])  # 空行，验证跳过
    ws.append(["1818", "5NE", "5NE 系统", "5NE System", "电气", "5NE", "5NE 电缆托盘",
               "PC5NE521103B25B43SD", "18185NE5YKS01-003", "INT-003", "5NE 电缆托盘接线图",
               "Cable Tray Wiring", "B", "CFC"])
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)


def make_embedded_xlsx() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "数据"
    ws["A1"] = "外部编码 T1={{T1}} T2={{T2}} 图号={{图号}}"
    ws["A2"] = "专业={{专业}} 英文专业={{英文专业}}"
    ws["A3"] = "无序直接占位={{内部编码}}"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def make_template(path: Path) -> None:
    doc = Document()
    p = doc.add_paragraph()
    p.add_run("图号：")
    # 故意把占位符拆分到多个 run，验证跨 run 替换
    p.add_run("{{图")
    p.add_run("号}}")
    p.add_run("  版本：{{版本}}")

    table = doc.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "内部编码"
    table.cell(0, 1).text = "{{内部编码}}"

    body_p = doc.add_paragraph()
    body_p.add_run("外部编码：{{外部编码}}；第 {{T1}} 位={{T1}}，状态={{图纸状态}}")

    section = doc.sections[0]
    section.header.paragraphs[0].text = "页眉：{{工程号}} / {{图名}}"
    section.footer.paragraphs[0].text = "页脚：{{版本}} {{图纸状态}}"

    path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(path)

    # 以“直接修改 ZIP 包”的方式嵌入 xlsx，模拟 Word OLE 内嵌表格
    raw = path.read_bytes()
    out_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw), "r") as src, zipfile.ZipFile(out_buf, "w", zipfile.ZIP_DEFLATED) as dst:
        for entry in src.infolist():
            dst.writestr(entry.filename, src.read(entry.filename))
        dst.writestr("word/embeddings/oleObject1.xlsx", make_embedded_xlsx())
    path.write_bytes(out_buf.getvalue())


def main() -> None:
    root = Path(__file__).parent / "fixtures"
    root.mkdir(parents=True, exist_ok=True)
    make_xlsx(root / "sample.xlsx")
    make_template(root / "sample_template.docx")
    print(root)


if __name__ == "__main__":
    main()