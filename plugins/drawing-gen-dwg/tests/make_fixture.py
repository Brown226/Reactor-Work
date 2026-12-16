"""生成 B1 验收清单 xlsx（14 列，含一行 -TM 目录行）。

数据来自检查案例 PDF 文件名；图名/英文图名为占位示例，用于跑通端到端流程。
"""
from __future__ import annotations

from pathlib import Path

from openpyxl import Workbook

HEADERS = [
    "工程号", "子项号", "子项名称", "子项名称英文", "外部编码", "图号",
    "图名", "英文图名", "版本", "图幅", "比例", "张数", "图纸状态", "图纸方向",
]

ROWS = [
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521101B25B43SD", "18185NE5YKS01-001",
     "5NE +8.50m 电缆主托盘剖面图（一）", "Main Cable Tray Sections Drawing (1)", "B", "A1", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521102B25B43SD", "18185NE5YKS01-002",
     "5NE +8.50m 电缆主托盘剖面图（二）", "Main Cable Tray Sections Drawing (2)", "B", "A0+1/4", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521103B25B43SD", "18185NE5YKS01-003",
     "5NE +8.50m 电缆主托盘剖面图（三）", "Main Cable Tray Sections Drawing (3)", "B", "A0", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521104B25B43SD", "18185NE5YKS01-004",
     "5NE +8.50m 电缆主托盘剖面图（四）", "Main Cable Tray Sections Drawing (4)", "B", "A0+1/4", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521105B25B43SD", "18185NE5YKS01-005",
     "5NE +8.50m 电缆主托盘剖面图（五）", "Main Cable Tray Sections Drawing (5)", "A", "A1", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521106B25B43SD", "18185NE5YKS01-006",
     "5NE +8.50m 电缆主托盘剖面图（六）", "Main Cable Tray Sections Drawing (6)", "B", "A0", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521107B25B43SD", "18185NE5YKS01-007",
     "5NE +8.50m 电缆主托盘剖面图（七）", "Main Cable Tray Sections Drawing (7)", "B", "A0", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521108B25B43SD", "18185NE5YKS01-008",
     "5NE +8.50m 电缆主托盘剖面图（八）", "Main Cable Tray Sections Drawing (8)", "B", "A0+1/4", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521109B25B43SD", "18185NE5YKS01-009",
     "5NE +8.50m 电缆主托盘剖面图（九）", "Main Cable Tray Sections Drawing (9)", "B", "A0", "1:50", "1", "CFC", ""],
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521110B25B43SD", "18185NE5YKS01-010",
     "5NE +8.50m 电缆主托盘剖面图（十）", "Main Cable Tray Sections Drawing (10)", "B", "A0", "1:50", "1", "CFC", ""],
    # 目录行（-TM）
    ["1818", "5NE", "5NE电缆托盘", "5NE Cable Tray", "PC5NE521TM1B25B43SD", "18185NE5YKS01-TM",
     "5NE 电缆主托盘图纸目录", "Document Contents", "B", "A4", "1:1", "1", "CFC", ""],
]


def main() -> None:
    fixtures = Path(__file__).parent / "fixtures"
    fixtures.mkdir(parents=True, exist_ok=True)
    out = fixtures / "案例清单-5NE.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "清单"
    ws.append(HEADERS)
    for row in ROWS:
        ws.append(row)
    wb.save(out)
    print(out)


if __name__ == "__main__":
    main()