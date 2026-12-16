"""把 fixtures 里的 CSV 清单转成 Excel，供案例回归使用。

原始工具的输入清单已丢失，这里按案例 PDF 的文件名与工具输出结果重建一份
10 行清单（源图幅沿用原工具的输出），仅用于回归，不代表真实项目清单。
"""

from __future__ import annotations

import csv
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Font

HERE = Path(__file__).resolve().parent
CSV_PATH = HERE / "fixtures" / "案例清单-5NE.csv"
XLSX_PATH = HERE / "fixtures" / "案例清单-5NE.xlsx"


def main() -> None:
    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.reader(fh))

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "图纸清单"
    for row in rows:
        sheet.append(row)
    for cell in sheet[1]:
        cell.font = Font(bold=True)

    widths = [6, 10, 8, 22, 6, 10, 22, 24, 8]
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[chr(64 + index)].width = width

    workbook.save(XLSX_PATH)
    print(f"已生成 {XLSX_PATH}")


if __name__ == "__main__":
    main()
