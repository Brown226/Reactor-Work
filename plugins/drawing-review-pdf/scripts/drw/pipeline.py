"""批量流程：清单 → 找 PDF → 认图幅 → 比对 → 签字框 → 报告。"""

from __future__ import annotations

import hashlib
import json
import os
import platform
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from . import __version__
from .excel_io import build_filename, load_rows, row_issues
from .pdfcompat import module as pdf_module
from .profile import ProfileError
from .report import write_report
from .sheet_size import SheetDetectError, detect, dimensions_for_code
from .stamp import StampError, stamp_pdf
from .textutil import match_pdf, sheet_code

Logger = Callable[[str], None]


def _scan_pdfs(pdf_dir: str, recursive: bool, exclude_dir: str | None = None) -> list[Path]:
    root = Path(pdf_dir)
    if not root.is_dir():
        raise FileNotFoundError(f"PDF 文件夹不存在: {pdf_dir}")

    exclude = Path(exclude_dir).resolve() if exclude_dir else None
    found: list[Path] = []
    for current, dirs, files in os.walk(root):
        current_path = Path(current).resolve()
        if exclude and (current_path == exclude or exclude in current_path.parents):
            dirs[:] = []
            continue
        if not recursive:
            dirs[:] = []
        for name in files:
            lower = name.lower()
            if not lower.endswith(".pdf"):
                continue
            if lower.endswith("_signed.pdf"):
                continue
            found.append(Path(current) / name)

    return sorted(found, key=lambda path: (str(path).lower(), path.name))


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _suggestion_for_mismatch(diff_w: float | None, diff_h: float | None) -> str:
    if diff_w is None or diff_h is None:
        return "核对源图幅与 PDF 实际尺寸"
    if diff_w > 5 and abs(diff_h) <= 5:
        return "PDF 只在长边加长，疑似出图时选了加长图幅，核对图幅代号"
    if diff_h > 5 and abs(diff_w) <= 5:
        return "PDF 只在高度方向增大，检查页面旋转或加长方向"
    if diff_w > 5 and diff_h > 5:
        return "PDF 比清单大，疑似出图时选大了一档纸型，核对打印设置"
    if diff_w < -5 and diff_h < -5:
        return "PDF 图幅比清单小，先核对是否选错纸型；若图纸内容比例正常，则不是缩印"
    return "长宽方向变化不一致，检查页面旋转、裁切或图幅代号写法"


def _suggestion_for_unknown(info: dict[str, Any] | None) -> str:
    if not info or not info.get("nearest"):
        return "检查 PDF 是否损坏或被裁切"
    near = info["nearest"]
    return (
        f"最接近 {near['code']}，宽差 {near['width_delta_mm']}mm、高差 {near['height_delta_mm']}mm；"
        "检查页边距/裁切，或调整 profile.sheet.margin"
    )


def run(
    profile: dict[str, Any],
    excel_path: str,
    pdf_dir: str,
    out_dir: str,
    *,
    enable_stamp: bool = True,
    recursive: bool = False,
    dry_run: bool = False,
    force_stamp: bool = False,
    log: Logger = print,
) -> dict[str, Any]:
    started = datetime.now().isoformat(timespec="seconds")
    rows = load_rows(excel_path, profile)
    pdfs = _scan_pdfs(
        pdf_dir, recursive, str(Path(out_dir) / "签字PDF") if not dry_run else None
    )
    stamp_enabled = bool(profile.get("stamp", {}).get("enabled", True))

    out_path = Path(out_dir)
    signed_dir = out_path / "签字PDF"
    if not dry_run:
        signed_dir.mkdir(parents=True, exist_ok=True)

    results: list[dict[str, Any]] = []
    stamped = 0
    stamp_skipped = 0
    stamp_failed = 0
    matched = 0
    missing = 0
    read_failed = 0
    unknown = 0
    blank_source = 0
    size_match = 0
    size_mismatch = 0
    issue_rows = 0
    processed_sources: dict[str, str] = {}

    log(f"清单 {len(rows)} 行；文件夹 {len(pdfs)} 个 PDF")

    for index, row in enumerate(rows, start=1):
        drawing_no = row.get("drawing_no", "").strip()
        try:
            issues = row_issues(row, profile)
        except Exception as exc:  # pragma: no cover - 防御
            issues = [f"清单校验失败: {exc}"]

        filename = ""
        try:
            filename = build_filename(row, profile)
        except ProfileError as exc:
            issues.append(f"文件名拼装失败: {exc}")
        if issues:
            issue_rows += 1

        found = match_pdf(pdfs, filename, drawing_no) if filename else {
            "path": None,
            "mode": "none",
            "score": 0,
            "candidates": [],
        }
        pdf_path = found["path"]
        match_mode = found["mode"]
        note: list[str] = []
        if found["candidates"]:
            note.append("同名候选多个，已取最短路径: " + "；".join(Path(p).name for p in found["candidates"]))

        source_raw = row.get("sheet_size", "").strip()
        source_sheet = sheet_code(source_raw, profile) if source_raw else ""
        pdf_sheet = ""
        verdict = ""
        error = ""
        diff_w: float | None = None
        diff_h: float | None = None
        suggestion = ""
        info: dict[str, Any] | None = None
        output_file = ""

        if pdf_path is None:
            missing += 1
            verdict = "缺失"
            error = "FILE_NOT_FOUND"
            suggestion = "PDF 目录里没有按文件名规则拼出的文件，检查清单文件名或目录"
            log(f"[{index}/{len(rows)}] 未找到 PDF: {filename or drawing_no}")
        else:
            matched += 1
            if pdf_path.name.lower().endswith("_signed.pdf"):
                note.append("输入是已签 PDF，建议使用原始出图 PDF 重新盖章")
            try:
                info = detect(str(pdf_path), profile)
            except SheetDetectError as exc:
                read_failed += 1
                error = exc.code
                verdict = "读取失败"
                suggestion = (
                    "PDF 已加密，先解密再校核" if exc.code == "PDF_ENCRYPTED"
                    else "PDF 损坏或不可读，重新导出后重试"
                )
                note.append(str(exc))
                log(f"[{index}/{len(rows)}] 图幅读取失败: {pdf_path.name}: {exc}")

            if info is not None:
                if info.get("page_count", 1) > 1:
                    note.append(f"PDF 共 {info['page_count']} 页，校核仅取第 {info['page_index'] + 1} 页")
                if info.get("code"):
                    pdf_sheet = info["code"]
                    expected = dimensions_for_code(source_sheet, profile) if source_sheet else None
                    if expected:
                        trim_w = info["source_width_mm"] - 2 * float(info.get("margin_x_mm") or 0)
                        trim_h = info["source_height_mm"] - 2 * float(info.get("margin_y_mm") or 0)
                        diff_w = round(trim_w - expected["width_mm"], 1)
                        diff_h = round(trim_h - expected["height_mm"], 1)

                    if not source_sheet:
                        blank_source += 1
                        verdict = "源图幅缺失"
                        suggestion = "清单源图幅为空，补填后重跑即可判定"
                    elif pdf_sheet == source_sheet:
                        size_match += 1
                        verdict = "✓"
                    else:
                        size_mismatch += 1
                        verdict = "✗"
                        suggestion = _suggestion_for_mismatch(diff_w, diff_h)
                        error = "SIZE_MISMATCH"
                        log(
                            f"[{index}/{len(rows)}] 图幅不一致: {drawing_no} "
                            f"源 {source_sheet} → PDF {pdf_sheet}"
                        )
                else:
                    unknown += 1
                    verdict = "未识别"
                    error = "SIZE_UNKNOWN"
                    suggestion = _suggestion_for_unknown(info)
                    log(
                        f"[{index}/{len(rows)}] 图幅未识别: {pdf_path.name} "
                        f"({info['source_width_mm']}×{info['source_height_mm']}mm)"
                    )

        if pdf_path is not None and pdf_path.name.lower().endswith("_signed.pdf"):
            pass

        if enable_stamp and stamp_enabled and pdf_path is not None and pdf_sheet and not dry_run:
            key = str(pdf_path.resolve()).lower()
            if key in processed_sources:
                stamp_skipped += 1
                note.append(f"同一 PDF 已被 {processed_sources[key]} 引用，跳过重复盖章")
            else:
                target = signed_dir / f"{pdf_path.stem}_signed.pdf"
                try:
                    status = stamp_pdf(
                        str(pdf_path), str(target), profile, info or {}, force=force_stamp
                    )
                    if status["stamped"]:
                        stamped += 1
                        output_file = status["path"]
                        processed_sources[key] = drawing_no
                    else:
                        stamp_skipped += 1
                        note.append("源 PDF 已带签字框，跳过（需要覆盖时加 --force-stamp）")
                except StampError as exc:
                    stamp_failed += 1
                    error = error or exc.code
                    note.append(f"签字失败: {exc}")
                    log(f"[{index}/{len(rows)}] 签字失败: {pdf_path.name}: {exc}")

        if issues:
            note.append("；".join(issues))

        results.append(
            {
                "index": index,
                "source_code": row.get("external_code", ""),
                "drawing_no": drawing_no,
                "source_sheet": source_sheet,
                "source_sheet_raw": source_raw,
                "pdf_sheet": pdf_sheet,
                "pdf_name": pdf_path.name if pdf_path else (filename or drawing_no),
                "pdf_path": str(pdf_path) if pdf_path else "",
                "diff_w_mm": diff_w,
                "diff_h_mm": diff_h,
                "match_mode": match_mode,
                "verdict": verdict,
                "error": error,
                "suggestion": suggestion,
                "output_file": output_file,
                "note": "；".join(note),
                "issues": issues,
            }
        )

    finish = datetime.now().isoformat(timespec="seconds")
    report_path = out_path / "对比结果.xlsx"
    manifest_path = out_path / "run.json"

    summary: dict[str, Any] = {
        "plugin_version": __version__,
        "profile_id": profile.get("id", ""),
        "started_at": started,
        "finish_time": finish,
        "excel": os.path.abspath(excel_path),
        "pdf_dir": os.path.abspath(pdf_dir),
        "out_dir": os.path.abspath(out_dir),
        "profile_sha256": _sha256_text(json.dumps(profile, ensure_ascii=False, sort_keys=True)),
        "excel_sha256": _sha256_file(excel_path),
        "total": len(results),
        "matched": matched,
        "missing": missing,
        "read_failed": read_failed,
        "unknown_size": unknown,
        "blank_source": blank_source,
        "size_match": size_match,
        "size_mismatch": size_mismatch,
        "issue_rows": issue_rows,
        "stamped": stamped,
        "stamp_skipped": stamp_skipped,
        "stamp_failed": stamp_failed,
        "dry_run": dry_run,
        "results": results,
    }

    clean = (
        missing == 0
        and read_failed == 0
        and unknown == 0
        and blank_source == 0
        and size_mismatch == 0
        and stamp_failed == 0
        and issue_rows == 0
    )
    summary["clean"] = clean
    summary["report"] = str(report_path)
    summary["signed_dir"] = str(signed_dir)
    summary["manifest"] = str(manifest_path)

    if not dry_run:
        write_report(str(report_path), profile, results, summary)
        manifest = {
            key: value for key, value in summary.items() if key != "results"
        }
        manifest["python"] = platform.python_version()
        try:
            mod = pdf_module()
            manifest["pymupdf"] = str(
                getattr(mod, "VersionBind", "") or getattr(mod, "__version__", "")
            )
        except Exception:
            manifest["pymupdf"] = ""
        with open(manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2)

    log(
        "完成：共 {total} 行，找到 PDF {matched}，缺失 {missing}，读取失败 {read_failed}，"
        "未识别 {unknown_size}，一致 {size_match}，不一致 {size_mismatch}，"
        "签字 {stamped}，跳过 {stamp_skipped}，失败 {stamp_failed}".format(**summary)
    )
    if not dry_run:
        log(f"报告: {report_path}")
    return summary
