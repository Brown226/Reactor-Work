"""命令行入口实现。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from . import __version__
from .pipeline import run as run_pipeline
from .profile import ProfileError, load
from .sheet_size import SheetDetectError, detect

DEFAULT_PROFILE = Path(__file__).resolve().parents[2] / "profiles" / "cnpe-5ne.json"


def _quiet(_: str) -> None:
    return None


def _print_summary(summary: dict[str, Any]) -> None:
    print("清单:", summary["excel"])
    print("PDF 目录:", summary["pdf_dir"])
    print(
        "结果: 共 {total} 行 | 找到 {matched} | 缺失 {missing} | 读取失败 {read_failed} "
        "| 未识别 {unknown_size} | 源图幅空 {blank_source} | 一致 {size_match} "
        "| 不一致 {size_mismatch} | 签字 {stamped} | 跳过 {stamp_skipped} "
        "| 失败 {stamp_failed} | 清单告警 {issue_rows}".format(**summary)
    )
    for item in summary["results"]:
        extra = f"  [{item['error']}]" if item.get("error") else ""
        print(
            "  {drawing_no}  源 {source_sheet}  PDF {pdf_sheet}  {verdict}{extra}".format(
                drawing_no=item["drawing_no"] or "-",
                source_sheet=item["source_sheet"] or "-",
                pdf_sheet=item["pdf_sheet"] or "-",
                verdict=item["verdict"] or "-",
                extra=extra,
            )
        )
    if summary.get("dry_run"):
        print("（dry-run：未写报告、未生成签字 PDF）")
    else:
        print("报告:", summary["report"])
        print("签字 PDF:", summary["signed_dir"])
        print("运行清单:", summary["manifest"])


def _detect_command(args: argparse.Namespace, profile: dict[str, Any]) -> int:
    from .pipeline import _scan_pdfs

    pdfs = _scan_pdfs(args.pdf_dir, args.recursive, None)
    try:
        if args.page.lower() == "all":
            wanted: list[int] | None = None
        else:
            wanted = [max(0, int(args.page) - 1)]
    except ValueError:
        print("--page 只能是整数或 all", file=sys.stderr)
        return 2

    items: list[dict[str, Any]] = []
    for path in pdfs:
        try:
            first = detect(str(path), profile, page_index=0)
            pages = list(range(first["page_count"])) if wanted is None else wanted
            for page_index in pages:
                info = first if page_index == 0 else detect(
                    str(path), profile, page_index=page_index
                )
                items.append(
                    {
                        "pdf": path.name,
                        "page": page_index + 1,
                        "sheet": info.get("code") if info else None,
                        "width_mm": info.get("source_width_mm") if info else None,
                        "height_mm": info.get("source_height_mm") if info else None,
                        "margin_mm": info.get("margin_x_mm") if info else None,
                        "rotation": info.get("rotation") if info else None,
                        "error": "",
                        "nearest": info.get("nearest") if info else None,
                    }
                )
        except SheetDetectError as exc:
            items.append(
                {
                    "pdf": path.name,
                    "page": 1,
                    "sheet": None,
                    "width_mm": None,
                    "height_mm": None,
                    "margin_mm": None,
                    "rotation": None,
                    "error": exc.code,
                    "message": str(exc),
                    "nearest": None,
                }
            )

    if args.json:
        print(json.dumps(items, ensure_ascii=False, indent=2))
    else:
        for item in items:
            if item.get("error"):
                print(f"{item['pdf']}  第 {item['page']} 页  [{item['error']}] {item.get('message', '')}")
                continue
            print(
                "{pdf}  第 {page} 页  {sheet}  {w}×{h}mm  边距 {m}mm  旋转 {r}°".format(
                    pdf=item["pdf"],
                    page=item["page"],
                    sheet=item["sheet"] or "未识别",
                    w=item["width_mm"],
                    h=item["height_mm"],
                    m="-" if item["margin_mm"] is None else item["margin_mm"],
                    r=item["rotation"],
                )
            )

    bad = [item for item in items if item.get("error") or not item.get("sheet")]
    return 0 if (args.allow_unknown or not bad) else 1


def _doctor_command(args: argparse.Namespace) -> int:
    from .doctor import doctor

    try:
        result = doctor(args.profile, args.excel, args.pdf_dir)
    except Exception as exc:  # pragma: no cover - 兜底
        print(f"体检失败: {exc}", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        for item in result["checks"]:
            mark = {"OK": "✓", "WARN": "!", "FAIL": "✗"}[item["level"]]
            print(f"[{mark}] {item['message']}")
            if item.get("suggestion"):
                print(f"    → {item['suggestion']}")
        print(f"体检结果: FAIL {result['fail']} / WARN {result['warn']}")
    return 0 if result["ok"] else 1


def _calibrate_command(args: argparse.Namespace, profile: dict[str, Any]) -> int:
    from .calibrate import CalibrateError, calibrate, merge_profile, write_profile

    try:
        result = calibrate(
            args.reference,
            profile,
            sheet_code=args.sheet,
            page_index=max(0, int(args.page) - 1),
        )
    except ValueError:
        print("--page 必须是整数", file=sys.stderr)
        return 2
    except CalibrateError as exc:
        print(f"校准失败: {exc}", file=sys.stderr)
        return 2

    if args.out:
        result["profile"] = write_profile(args.out, merge_profile(profile, result["patch"]))

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(result["patch"], ensure_ascii=False, indent=2))
        diff = result["diff"]
        print("与原 profile 的偏差（mm）:", json.dumps(diff, ensure_ascii=False))
        if result["missing_labels"]:
            print("未在参照 PDF 中找到的签名位:", "、".join(result["missing_labels"]))
        if args.out:
            print("已写入 profile:", result["profile"])
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="drawing_review",
        description="施工图 PDF 图幅校核与签字位生成（drawing-review-pdf 插件内核）。",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command")

    run_cmd = sub.add_parser("run", help="按清单比对图幅并生成签字 PDF")
    run_cmd.add_argument("--excel", required=True, help="图纸清单 Excel")
    run_cmd.add_argument("--pdf-dir", required=True, help="PDF 文件夹")
    run_cmd.add_argument("--out", required=True, help="输出目录（生成 对比结果.xlsx、run.json 与 签字PDF/）")
    run_cmd.add_argument("--profile", default=str(DEFAULT_PROFILE), help="profile JSON 路径")
    run_cmd.add_argument("--no-stamp", action="store_true", help="只比对，不生成签字 PDF")
    run_cmd.add_argument("--recursive", action="store_true", help="递归扫描 PDF 子目录")
    run_cmd.add_argument("--dry-run", action="store_true", help="只跑流程，不写报告、不盖章")
    run_cmd.add_argument("--force-stamp", action="store_true", help="源 PDF 已带签字框时也重新盖")
    run_cmd.add_argument("--exit-zero", action="store_true", help="无论是否有差异都返回 0（兼容旧脚本）")
    run_cmd.add_argument("--json", action="store_true", help="只输出 JSON 摘要，便于 Agent 解析")

    detect_cmd = sub.add_parser("detect", help="只识别 PDF 文件夹里每份图的图幅")
    detect_cmd.add_argument("--pdf-dir", required=True, help="PDF 文件夹")
    detect_cmd.add_argument("--profile", default=str(DEFAULT_PROFILE), help="profile JSON 路径")
    detect_cmd.add_argument("--recursive", action="store_true", help="递归扫描 PDF 子目录")
    detect_cmd.add_argument("--page", default="1", help="页号（1 开始）或 all，默认首页")
    detect_cmd.add_argument("--allow-unknown", action="store_true", help="有未识别文件也返回 0")
    detect_cmd.add_argument("--json", action="store_true", help="输出 JSON")

    doctor_cmd = sub.add_parser("doctor", help="体检 profile、清单与 PDF 目录")
    doctor_cmd.add_argument("--profile", default=str(DEFAULT_PROFILE), help="profile JSON 路径")
    doctor_cmd.add_argument("--excel", default=None, help="图纸清单 Excel（可选）")
    doctor_cmd.add_argument("--pdf-dir", default=None, help="PDF 文件夹（可选）")
    doctor_cmd.add_argument("--json", action="store_true", help="输出 JSON")

    cal_cmd = sub.add_parser("calibrate", help="从已签参照 PDF 反推签字框坐标")
    cal_cmd.add_argument("--reference", required=True, help="已盖章的参照 PDF")
    cal_cmd.add_argument("--profile", default=str(DEFAULT_PROFILE), help="基础 profile JSON")
    cal_cmd.add_argument("--sheet", default=None, help="强制指定图幅代号（参照 PDF 认不出时用）")
    cal_cmd.add_argument("--page", default="1", help="参照 PDF 页号（1 开始）")
    cal_cmd.add_argument("--out", default=None, help="把合并后的完整 profile 写到该路径")
    cal_cmd.add_argument("--json", action="store_true", help="输出 JSON")

    return parser


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    parser = build_parser()
    args = parser.parse_args(argv)
    if not args.command:
        parser.print_help()
        return 2

    if args.command == "doctor":
        return _doctor_command(args)

    try:
        profile = load(args.profile)
    except (OSError, ProfileError, json.JSONDecodeError) as exc:
        print(f"profile 读取失败: {exc}", file=sys.stderr)
        return 2

    if args.command == "calibrate":
        return _calibrate_command(args, profile)

    log = _quiet if getattr(args, "json", False) else print

    try:
        if args.command == "detect":
            return _detect_command(args, profile)

        summary = run_pipeline(
            profile,
            args.excel,
            args.pdf_dir,
            args.out,
            enable_stamp=not args.no_stamp,
            recursive=args.recursive,
            dry_run=args.dry_run,
            force_stamp=args.force_stamp,
            log=log,
        )
        if args.json:
            print(json.dumps(summary, ensure_ascii=False, indent=2))
        else:
            _print_summary(summary)
        if args.exit_zero:
            return 0
        return 0 if summary["clean"] else 1
    except (FileNotFoundError, ProfileError, OSError) as exc:
        print(f"执行失败: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # 兜底：不要给 Agent 抛 traceback
        print(f"执行失败（未预期错误）: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())