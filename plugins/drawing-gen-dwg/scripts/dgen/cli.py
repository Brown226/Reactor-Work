"""命令行入口：doctor / scan / plan / run / tm / template。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from . import __version__
from .attrs import template_name
from .cad import probe_environment
from .errors import DgenError
from .excel_io import load_rows
from .plan import build_plan
from .profile import load_profile
from .report import write_json, write_report
from .runner import execute
from .templates import coverage, scan_templates
from .tm import build_header, export_schedule, generate_index


def _default_profile() -> Path:
    root = Path(__file__).resolve().parents[2]
    return root / "profiles" / "cnpe-c5.json"


def _emit(payload: dict[str, Any], as_json: bool) -> None:
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2))


def _log(message: str) -> None:
    # 进度走 stderr，stdout 只留结构化结果，便于直接管道给下游解析
    print(message, file=sys.stderr, flush=True)


def _prepare(args: argparse.Namespace):
    profile_path = Path(args.profile) if args.profile else _default_profile()
    if not profile_path.is_file():
        raise DgenError(
            f"profile 不存在: {profile_path}",
            code="PROFILE_MISSING",
            hint="用 --profile 指定项目 profile，或复制 profiles/cnpe-c5.json 改成自己的项目。",
        )
    profile = load_profile(profile_path)
    if getattr(args, "templates", None):
        profile["template"]["dir"] = str(Path(args.templates).resolve())
    if not profile["template"].get("dir"):
        raise DgenError(
            "没有指定模板目录",
            code="TEMPLATE_DIR_MISSING",
            hint="加 --templates <DWG 模板目录>，或在 profile.template.dir 里写死。",
        )
    return profile


def cmd_doctor(args: argparse.Namespace) -> int:
    profile = load_profile(Path(args.profile)) if args.profile else load_profile(_default_profile())
    if args.templates:
        profile["template"]["dir"] = str(Path(args.templates).resolve())
    report = probe_environment(profile)
    report["python"] = sys.version.split()[0]
    report["version"] = __version__
    _emit(report, True)
    return 0 if report["ok"] else 2


def cmd_scan(args: argparse.Namespace) -> int:
    profile = _prepare(args)
    block = args.block or profile["template"].get("block", "标题栏")
    index = scan_templates(
        profile["template"]["dir"],
        block=block,
        refresh=args.refresh,
        log=_log,
    )
    cover = coverage(index.values(), block)
    payload = {
        "templates_dir": profile["template"]["dir"],
        "block": block,
        "count": len(index),
        "with_block": [n for n, i in index.items() if i.has_block(block)],
        "without_block": [n for n, i in index.items() if not i.has_block(block) and not i.error],
        "broken": {n: i.error for n, i in index.items() if i.error},
        "coverage": cover,
        "detail": {n: i.to_dict() for n, i in index.items()},
    }
    _emit(payload, True)
    return 0


def cmd_plan(args: argparse.Namespace) -> int:
    profile = _prepare(args)
    rows, meta = load_rows(args.excel, profile)
    index = scan_templates(
        profile["template"]["dir"],
        block=profile["template"].get("block", "标题栏"),
    )
    out_dir = args.out or Path(args.excel).parent
    plan = build_plan(
        rows,
        profile,
        index,
        out_dir=out_dir,
        only_rows=_parse_rows(args.rows),
        skip_existing=not args.overwrite,
    )
    payload = {
        "excel": meta,
        "plan": {
            "out_dir": plan["out_dir"],
            "block": plan["block"],
            "summary": plan["summary"],
            "error_codes": plan["error_codes"],
            "warning_codes": plan["warning_codes"],
            "errors": plan["errors"],
            "warnings": plan["warnings"][:50],
            "tasks": [
                {
                    "row": t["row"],
                    "drawing_no": t["drawing_no"],
                    "template": t["template_name"],
                    "out_name": t["out_name"],
                    "sheet": f"{t['sheet_index']}/{t['sheet_total']}",
                    "skip": t["skip"],
                }
                for t in plan["tasks"]
            ],
        },
    }
    _emit(payload, True)
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    profile = _prepare(args)
    rows, meta = load_rows(args.excel, profile)
    _log(f"清单 {meta['rows']} 行（表头第 {meta['header_row']} 行，工作表 {meta['sheet']}）")

    index = scan_templates(
        profile["template"]["dir"],
        block=profile["template"].get("block", "标题栏"),
        refresh=args.refresh_templates,
        log=_log,
    )
    out_dir = args.out or Path(args.excel).parent
    plan = build_plan(
        rows,
        profile,
        index,
        out_dir=out_dir,
        only_rows=_parse_rows(args.rows),
        skip_existing=not args.overwrite,
    )
    summary = plan["summary"]
    _log(
        "计划：{sheets} 张 / {rows} 行；待生成 {to_generate}，已存在跳过 {skip_existing}；"
        "预检错误 {errors}，警告 {warnings}".format(**summary)
    )
    for issue in plan["errors"][:10]:
        _log(f"  ! [{issue['code']}] 第 {issue['row']} 行 {issue.get('drawing_no', '')}: {issue['message']}")

    if plan["errors"]:
        failed_path = Path(out_dir) / "预检失败.json"
        failed_path.parent.mkdir(parents=True, exist_ok=True)
        failed_path.write_text(
            json.dumps(plan["errors"], ensure_ascii=False, indent=2), encoding="utf-8"
        )
        _log(f"预检错误已写入 {failed_path}")

    if plan["planned"] == 0 and plan["errors"]:
        _emit(
            {
                "ok": False,
                "stage": "plan",
                "summary": summary,
                "errors": plan["errors"],
            },
            True,
        )
        return 2

    result = execute(
        plan,
        profile,
        log=_log,
        jsonl_path=Path(out_dir) / "生成明细.jsonl",
    )

    report_path = write_report(
        Path(out_dir) / "生成报告.xlsx",
        plan=plan,
        result=result,
        excel_path=str(Path(args.excel).resolve()),
        template_dir=profile["template"]["dir"],
    )
    json_path = write_json(
        Path(out_dir) / "生成摘要.json",
        plan=plan,
        result=result,
        extra={"excel": meta, "report": report_path},
    )

    payload = {
        "ok": result["summary"]["failed"] == 0,
        "summary": result["summary"],
        "plan_summary": summary,
        "report": report_path,
        "json": json_path,
        "out_dir": plan["out_dir"],
        "errors": plan["errors"],
        "failures": [r for r in result["records"] if r["status"] != "ok"],
    }
    _emit(payload, True)
    return 0 if payload["ok"] else 1


def cmd_tm(args: argparse.Namespace) -> int:
    profile = _prepare(args) if args.profile or args.templates else load_profile(_default_profile())
    rows, meta = load_rows(args.excel, profile)
    target_column = profile["attributes"].get("external_code", {}).get("column", "外部编码")

    header = None
    for row in rows:
        if (row.get("图号", "") or "").strip().upper().endswith("-TM"):
            header = row
            break
    if header is None:
        raise DgenError(
            "清单里没有图号以 -TM 结尾的行",
            code="TM_ROW_MISSING",
            hint="图纸目录那一行的图号通常以 -TM 结尾，用于取工程号、子项号与版次。",
        )

    # 模板选择：显式 --template 优先；否则按工程号选 1818 专用模板或通用目录模板
    if args.template:
        tmpl_path = args.template
    else:
        tmpl_name = "1818目录模板.xlsx" if (header.get("工程号", "") or "").strip() == "1818" else "目录模板.xlsx"
        tmpl_path = Path(profile["template"]["dir"]) / tmpl_name

    # 目录图也列在目录里（与源码一致，保留 TM 行本身）；序号由模板行内序号或顺序号生成
    prepared = [dict(row) for row in rows]
    header_values = build_header(header, english=args.bilingual)

    if args.out:
        out_path = args.out
    else:
        stem = (
            f"{header.get(target_column, '')}{header.get('版本', '')}"
            f"{header.get('图纸状态', '')} ({header.get('图号', '')})"
        )
        out_path = Path(args.excel).parent / f"{stem}.xlsx"

    result = generate_index(
        tmpl_path,
        out_path,
        prepared,
        header_values,
        log=_log,
    )
    result["template_row"] = {
        "external_code": header.get(target_column, ""),
        "drawing_no": header.get("图号", ""),
    }
    _emit(result, True)
    return 0


def cmd_template(args: argparse.Namespace) -> int:
    result = export_schedule(args.out, sample=not args.empty)
    _emit(result, True)
    return 0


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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="drawing_gen",
        description="Excel 清单批量生成 DWG 施工图（AutoCAD COM 无界面出图）",
    )
    parser.add_argument("--version", action="version", version=f"drawing_gen {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser, need_excel: bool = True) -> None:
        if need_excel:
            p.add_argument("--excel", required=True, help="图纸清单 xlsx")
        p.add_argument("--templates", help="DWG 模板目录")
        p.add_argument("--profile", help="项目 profile 路径")
        p.add_argument("--out", help="输出目录（默认与清单同目录）")
        p.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")

    p_doctor = sub.add_parser("doctor", help="环境体检")
    p_doctor.add_argument("--profile")
    p_doctor.add_argument("--templates")
    p_doctor.set_defaults(func=cmd_doctor)

    p_scan = sub.add_parser("scan", help="扫描模板目录，输出块名与属性矩阵")
    p_scan.add_argument("--templates", required=True)
    p_scan.add_argument("--profile")
    p_scan.add_argument("--block", help="图签块名（默认取 profile）")
    p_scan.add_argument("--refresh", action="store_true", help="忽略缓存重扫")
    p_scan.set_defaults(func=cmd_scan)

    p_plan = sub.add_parser("plan", help="预检并输出生成计划（不启动 CAD）")
    common(p_plan)
    p_plan.add_argument("--rows", help="只处理这些清单行，如 2,3,5-8")
    p_plan.add_argument("--overwrite", action="store_true", help="已存在也重新生成")
    p_plan.set_defaults(func=cmd_plan)

    p_run = sub.add_parser("run", help="批量生成 DWG")
    common(p_run)
    p_run.add_argument("--rows", help="只处理这些清单行，如 2,3,5-8")
    p_run.add_argument("--overwrite", action="store_true", help="覆盖已存在文件")
    p_run.add_argument("--refresh-templates", action="store_true", help="忽略模板缓存")
    p_run.set_defaults(func=cmd_run)

    p_tm = sub.add_parser("tm", help="按模板生成图纸目录 Excel")
    p_tm.add_argument("--excel", required=True)
    p_tm.add_argument("--template", help="目录模板 xlsx（含 {{#ROW}}）；省略则按工程号自动选")
    p_tm.add_argument("--out", help="输出 xlsx；默认与清单同目录")
    p_tm.add_argument("--profile")
    p_tm.add_argument("--templates")
    p_tm.add_argument("--bilingual", action="store_true", help="双语目录")
    p_tm.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")
    p_tm.set_defaults(func=cmd_tm)

    p_template = sub.add_parser("template", help="导出标准清单模板 xlsx")
    p_template.add_argument("--out", required=True)
    p_template.add_argument("--empty", action="store_true", help="不写示例行")
    p_template.add_argument("--json", action="store_true", help="输出 JSON（默认即 JSON）")
    p_template.set_defaults(func=cmd_template)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except DgenError as exc:
        print(
            json.dumps(
                {"ok": False, "error": exc.to_dict()}, ensure_ascii=False, indent=2
            )
        )
        return 2
    except KeyboardInterrupt:
        print("已中断", file=sys.stderr)
        return 130