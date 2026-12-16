"""插件体检：profile、清单、PDF 目录与签字几何的静态检查。

目标是把"跑到一半才报错"提前成一条命令，输出可直接照做的建议。
"""

from __future__ import annotations

import os
from collections import Counter
from typing import Any

from .excel_io import NUMERIC_FIELDS, build_filename, load_rows, row_issues
from .pdfcompat import module as pdf_module
from .profile import ProfileError, load
from .report import DEFAULT_COLUMNS
from .sheet_size import SheetDetectError, candidates, detect
from .stamp import _merge


def _check(level: str, code: str, message: str, suggestion: str = "") -> dict[str, str]:
    return {"level": level, "code": code, "message": message, "suggestion": suggestion}


def _stamp_geometry_checks(profile: dict[str, Any]) -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []
    cfg = profile["stamp"]
    labels = cfg.get("labels") or []
    layout = cfg.get("labels_layout") or {}
    offsets = layout.get("bottom_offsets_mm") or []
    if labels and offsets and len(labels) != len(offsets):
        checks.append(_check("FAIL", "STAMP_LABELS", "签名位数量与偏移数量不一致"))
        return checks

    font = str(cfg.get("font", "china-s"))
    size = float(cfg.get("font_size_pt", 7.5))
    if labels:
        try:
            pdf_module().get_text_length(labels[0], fontname=font, fontsize=size)
        except Exception as exc:
            checks.append(
                _check(
                    "FAIL",
                    "STAMP_FONT",
                    f"字体 {font} 不可用（{exc}），签字文字可能画不出来",
                    "换成 china-s 或内置字体",
                )
            )

    overrides = cfg.get("size_overrides") or {}
    for item in candidates(profile):
        code = item["code"]
        override = overrides.get(code, {})
        box = _merge(cfg.get("box", {}), override.get("box"))
        layout_eff = _merge(layout, override.get("labels_layout"))
        need_w = float(box["right_inset_mm"]) + float(box["width_mm"])
        need_h = float(box["bottom_offset_mm"]) + float(box["height_mm"])
        if need_w > item["width_mm"] + 2 or need_h > item["height_mm"] + 2:
            checks.append(
                _check(
                    "FAIL",
                    "STAMP_OUT_OF_PAGE",
                    f"{code} 的签字框放不下（需要 {need_w:.1f}×{need_h:.1f}mm，"
                    f"页面 {item['width_mm']:.1f}×{item['height_mm']:.1f}mm）",
                    "在 stamp.size_overrides 里为该图幅单独设置 box",
                )
            )
            continue
        label_x = float(layout_eff.get("x_right_inset_mm", 0))
        if label_x + float(layout_eff.get("column_width_pt", 30)) / 2.835 > item["width_mm"]:
            checks.append(
                _check(
                    "WARN",
                    "STAMP_LABEL_X",
                    f"{code} 的签名文字可能超出页面右边界",
                    "检查 labels_layout.x_right_inset_mm",
                )
            )
    return checks


def _excel_checks(excel_path: str, profile: dict[str, Any]) -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []
    if not os.path.isfile(excel_path):
        return [_check("FAIL", "EXCEL_MISSING", f"清单不存在: {excel_path}")]
    try:
        rows = load_rows(excel_path, profile)
    except Exception as exc:
        return [_check("FAIL", "EXCEL_HEADER", f"清单读取失败: {exc}", "核对表头列名或 profile 别名")]

    checks.append(_check("OK", "EXCEL_ROWS", f"读取 {len(rows)} 行清单"))
    issue_count = 0
    fail_count = 0
    for row in rows:
        issues = row_issues(row, profile)
        if not issues:
            continue
        issue_count += 1
        if any("必填" in item for item in issues):
            fail_count += 1
        checks.append(
            _check(
                "FAIL" if any("必填" in item for item in issues) else "WARN",
                "EXCEL_ROW",
                f"{row.get('drawing_no', '') or '(无图号)'}: {'；'.join(issues)}",
                "修正清单字段后重跑",
            )
        )
    if issue_count and not fail_count:
        checks.append(_check("OK", "EXCEL_ISSUES", f"{issue_count} 行有告警，不影响主流程"))

    codes = [row.get("external_code", "") for row in rows if row.get("external_code")]
    duplicates = [value for value, count in Counter(codes).items() if count > 1]
    if duplicates:
        checks.append(
            _check("WARN", "EXCEL_DUP_CODE", "外部编码重复: " + "、".join(duplicates[:5]))
        )

    drawing_nos = [row.get("drawing_no", "") for row in rows if row.get("drawing_no")]
    duplicate_drawings = [value for value, count in Counter(drawing_nos).items() if count > 1]
    if duplicate_drawings:
        checks.append(
            _check("WARN", "EXCEL_DUP_DRAWING", "图号重复: " + "、".join(duplicate_drawings[:5]))
        )

    numeric = [row.get("drawing_no", "") for row in rows if "external_code" in row.get(NUMERIC_FIELDS, "")]
    if numeric:
        checks.append(
            _check(
                "WARN",
                "EXCEL_NUMERIC_CODE",
                f"{len(numeric)} 行外部编码是数字格式，19 位会丢精度",
                "把该列设为文本后重新导出清单",
            )
        )

    for row in rows[:3]:
        try:
            build_filename(row, profile)
        except ProfileError as exc:
            checks.append(_check("FAIL", "EXCEL_TEMPLATE", str(exc)))
            break
    return checks


def _pdf_checks(pdf_dir: str, profile: dict[str, Any]) -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []
    if not os.path.isdir(pdf_dir):
        return [_check("FAIL", "PDF_DIR_MISSING", f"PDF 目录不存在: {pdf_dir}")]

    from .pipeline import _scan_pdfs

    pdfs = _scan_pdfs(pdf_dir, True, None)
    checks.append(_check("OK", "PDF_COUNT", f"发现 {len(pdfs)} 份 PDF"))
    if not pdfs:
        return checks

    names = Counter(path.name.lower() for path in pdfs)
    duplicates = [name for name, count in names.items() if count > 1]
    if duplicates:
        checks.append(
            _check("WARN", "PDF_DUP_NAME", "PDF 重名: " + "、".join(duplicates[:5]), "同名文件会导致输出互相覆盖")
        )

    unknown = []
    failed = []
    for path in pdfs:
        try:
            info = detect(str(path), profile)
        except SheetDetectError as exc:
            failed.append(f"{path.name}: {exc}")
            continue
        if not info or not info.get("code"):
            unknown.append(f"{path.name} ({info['source_width_mm']}×{info['source_height_mm']}mm)")
    if failed:
        checks.append(_check("FAIL", "PDF_READ", f"{len(failed)} 份读取失败", "；".join(failed[:3])))
    if unknown:
        checks.append(
            _check(
                "WARN",
                "PDF_UNKNOWN",
                f"{len(unknown)} 份图幅未识别",
                "；".join(unknown[:5]) + "；检查页边距或放宽 profile.sheet.margin",
            )
        )
    return checks


def _report_checks(profile: dict[str, Any]) -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []
    valid = {column["key"] for column in DEFAULT_COLUMNS}
    raw = profile.get("report", {}).get("columns") or []
    for column in raw:
        if isinstance(column, dict) and column.get("key") not in valid:
            checks.append(
                _check(
                    "WARN",
                    "REPORT_COLUMN",
                    f"报告列 {column.get('key')} 不在已知字段里，将输出空值",
                    f"可用字段: {', '.join(sorted(valid))}",
                )
            )
    return checks


def doctor(profile_path: str, excel_path: str | None = None, pdf_dir: str | None = None) -> dict[str, Any]:
    checks: list[dict[str, str]] = []
    try:
        profile = load(profile_path)
        checks.append(_check("OK", "PROFILE", f"profile 可读: {profile.get('name', profile_path)}"))
    except (OSError, ProfileError, ValueError) as exc:
        return {
            "ok": False,
            "fail": 1,
            "warn": 0,
            "checks": [_check("FAIL", "PROFILE", f"profile 读取失败: {exc}")],
        }

    checks.extend(_stamp_geometry_checks(profile))
    checks.extend(_report_checks(profile))
    if excel_path:
        checks.extend(_excel_checks(excel_path, profile))
    if pdf_dir:
        checks.extend(_pdf_checks(pdf_dir, profile))

    fail = sum(1 for item in checks if item["level"] == "FAIL")
    warn = sum(1 for item in checks if item["level"] == "WARN")
    return {"ok": fail == 0, "fail": fail, "warn": warn, "checks": checks}
