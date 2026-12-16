"""案例回归：用 13 份真实 PDF 校验图幅识别与签字输出。

用法：
    python tests/check_case.py --pdf-dir "E:\\工作\\Reactor-Work\\额外资源补充\\检查案例"
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from drw.pipeline import run  # noqa: E402
from drw.profile import load  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="drawing-review-pdf 案例回归")
    parser.add_argument(
        "--pdf-dir",
        default=str(Path(__file__).resolve().parents[3] / "额外资源补充" / "检查案例"),
        help="案例 PDF 文件夹",
    )
    parser.add_argument("--excel", default=str(ROOT / "tests" / "fixtures" / "案例清单-5NE.xlsx"))
    parser.add_argument("--profile", default=str(ROOT / "profiles" / "cnpe-5ne.json"))
    parser.add_argument("--out", default=None, help="输出目录，默认临时目录")
    args = parser.parse_args()

    expected = json.loads((ROOT / "tests" / "expected.json").read_text(encoding="utf-8"))
    out_dir = args.out or tempfile.mkdtemp(prefix="drawing-review-case-")

    summary = run(
        load(args.profile),
        args.excel,
        args.pdf_dir,
        out_dir,
        enable_stamp=True,
        log=lambda _: None,
    )

    failures: list[str] = []
    for key in ("total", "matched", "missing", "unknown_size", "size_match", "size_mismatch", "stamped"):
        if summary[key] != expected[key]:
            failures.append(f"{key}: 期望 {expected[key]}，实际 {summary[key]}")

    for drawing_no, want in expected["verdicts"].items():
        row = next((r for r in summary["results"] if r["drawing_no"] == drawing_no), None)
        if row is None:
            failures.append(f"{drawing_no}: 清单里没有这一行")
            continue
        for field, want_key in (("source_sheet", "source"), ("pdf_sheet", "pdf"), ("verdict", "verdict")):
            if row[field] != want[want_key]:
                failures.append(
                    f"{drawing_no}.{field}: 期望 {want[want_key]}，实际 {row[field]}"
                )

    if failures:
        print("FAIL")
        for item in failures:
            print(" -", item)
        print("输出目录:", out_dir)
        return 1

    print("PASS")
    print(f"输出目录: {out_dir}")
    print(f"报告: {summary['report']}")
    print(f"签字 PDF: {summary['stamped']} 份 → {summary['signed_dir']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
