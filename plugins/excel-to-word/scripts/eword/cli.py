"""命令行入口：doctor / read / template / run。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from . import __version__
from .docx_io import list_placeholders
from .errors import EwordError
from .excel_io import export_template, load_rows
from .profile import load_profile
from .report import write_report, write_summary
from .runner import run_batch


def _emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def _default_profile() -> Path:
    return Path(__file__).resolve().parents[2] / "profiles" / "default.json"


def _parse_rows(text: str | None) -> list[int] | None:
    if not text:
        return None
    values: list[int] = []
    for chunk in text.replace("，", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "-" in chunk:
            start, _, end = chunk.partition("-")
            if start.strip().isdigit() and end.strip().isdigit():
                values.extend(range(int(start), int(end) + 1))
                continue
        if chunk.isdigit():
            values.append(int(chunk))
    return values or None


def _load(args: argparse.Namespace) -> dict[str, Any]:
    if getattr(args, "profile", None):
        profile = load_profile(args.profile)
    else:
        default_profile = _default_profile()
        profile = load_profile(default_profile if default_profile.is_file() else None)
    if getattr(args, "sheet", None):
        profile.setdefault("excel", {})["sheet_name"] = args.sheet
    return profile


def cmd_doctor(args: argparse.Namespace) -> int:
    report: dict[str, Any] = {"ok": True, "checks": [], "version": __version__}
    report["python"] = sys.version.split()[0]

    def add(name: str, ok: bool, detail: str) -> None:
        report["checks"].append({"name": name, "ok": ok, "detail": detail})
        if not ok:
            report["ok"] = False

    try:
        import openpyxl  # noqa: F401

        add("python:openpyxl", True, "已安装")
    except ImportError:
        add("python:openpyxl", False, "缺失，无法读写 Excel / 报告")
    try:
        import docx  # noqa: F401

        add("python:python-docx", True, "已安装（仅测试/辅助用，主流程使用 ZIP+XML）")
    except ImportError:
        add("python:python-docx", True, "未安装（主流程不依赖）")

    try:
        import win32com  # noqa: F401

        add("python:win32com", True, "已安装（可选：--refresh-ole 用）")
    except ImportError:
        add("python:win32com", True, "未安装（可选能力，不影响生成）")

    if args.excel:
        try:
            profile = _load(args)
            _headers, rows, meta = load_rows(args.excel, profile)
            add("Excel 清单", True, f"{meta['rows']} 行，工作表 {meta['sheet']}")
            report["excel"] = meta
            report["row_count"] = len(rows)
        except Exception as exc:
            add("Excel 清单", False, str(exc))

    if args.template:
        template = Path(args.template)
        if not template.is_file():
            add("Word 模板", False, f"不存在: {template}")
        else:
            try:
                placeholders = list_placeholders(template)
                add("Word 模板", True, f"{template.name}；占位符 {len(placeholders)} 个")
                report["placeholders"] = placeholders
            except Exception as exc:
                add("Word 模板", False, str(exc))

    _emit(report)
    return 0 if report["ok"] else 2


def cmd_read(args: argparse.Namespace) -> int:
    profile = _load(args)
    headers, rows, meta = load_rows(args.excel, profile)
    selected = rows
    if args.rows:
        wanted = set(_parse_rows(args.rows) or [])
        selected = [r for r in rows if int(r.get("_row_no", 0)) in wanted]
    payload = {
        "meta": meta,
        "headers": headers,
        "rows": selected[: args.limit] if args.limit else selected,
        "total": len(selected),
    }
    _emit(payload)
    return 0


def cmd_template(args: argparse.Namespace) -> int:
    path = export_template(args.out)
    _emit({"path": path})
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    profile = _load(args)
    excel = Path(args.excel)
    out_dir = Path(args.out) if args.out else excel.parent / "生成Word"
    result = run_batch(
        excel_path=excel,
        template_path=args.template,
        out_dir=out_dir,
        profile=profile,
        rows=_parse_rows(args.rows),
        conflict=args.conflict,
        refresh_ole=True if args.refresh_ole else None,
        log=_log,
    )
    report_path = write_report(
        out_dir / "生成报告.xlsx",
        result["records"],
        excel_path=str(excel.resolve()),
        template_path=str(Path(args.template).resolve()),
        out_dir=str(out_dir.resolve()),
    )
    summary_payload = {
        "summary": result["summary"],
        "meta": result["meta"],
        "records": result["records"],
        "report": report_path,
        "template": str(Path(args.template).resolve()),
    }
    summary_path = write_summary(out_dir / "生成摘要.json", summary_payload)
    payload = {
        "ok": result["summary"]["failed"] == 0,
        "summary": result["summary"],
        "report": report_path,
        "json": summary_path,
        "out_dir": str(out_dir.resolve()),
        "records": result["records"],
    }
    _emit(payload)
    return 0 if payload["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="excel_to_word",
        description="Excel 清单逐行批量生成带模板 OLE 内嵌的 Word 文档",
    )
    parser.add_argument("--version", action="version", version=f"excel_to_word {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_doctor = sub.add_parser("doctor", help="环境与模板体检")
    p_doctor.add_argument("--excel")
    p_doctor.add_argument("--template")
    p_doctor.add_argument("--profile")
    p_doctor.set_defaults(func=cmd_doctor)

    p_read = sub.add_parser("read", help="读取 Excel 清单预览（含 T1~T19 拆分）")
    p_read.add_argument("--excel", required=True)
    p_read.add_argument("--profile")
    p_read.add_argument("--sheet")
    p_read.add_argument("--rows", help="只显示这些行号，如 2,3,5-8")
    p_read.add_argument("--limit", type=int, default=5, help="最多显示前 N 行，0 表示全部")
    p_read.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")
    p_read.set_defaults(func=cmd_read)

    p_template = sub.add_parser("template", help="导出标准 Excel 模板")
    p_template.add_argument("--out", required=True)
    p_template.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")
    p_template.set_defaults(func=cmd_template)

    p_run = sub.add_parser("run", help="按模板批量生成 Word")
    p_run.add_argument("--excel", required=True, help="Excel 清单 .xlsx")
    p_run.add_argument("--template", required=True, help="Word 模板 .docx")
    p_run.add_argument("--out", help="输出目录（默认：清单同目录/生成Word）")
    p_run.add_argument("--profile", help="profile JSON（默认 profiles/default.json）")
    p_run.add_argument("--sheet", help="工作表名称（默认第一个）")
    p_run.add_argument("--rows", help="只处理这些行号（Excel 实际行号，如 2,3,5-8）")
    p_run.add_argument("--conflict", choices=["overwrite", "skip"], help="已存在文件策略")
    p_run.add_argument("--refresh-ole", action="store_true", help="生成后用本机 Word 刷新域（需 Office/pywin32）")
    p_run.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")
    p_run.set_defaults(func=cmd_run)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except EwordError as exc:
        _emit({"ok": False, "error": exc.to_dict()})
        return 2
    except KeyboardInterrupt:
        _emit({"ok": False, "error": {"code": "CANCELLED", "message": "用户取消"}})
        return 130
    except Exception as exc:  # pragma: no cover
        _emit({"ok": False, "error": {"code": "UNEXPECTED", "message": str(exc)}})
        return 2