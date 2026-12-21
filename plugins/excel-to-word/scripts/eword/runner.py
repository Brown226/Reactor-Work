"""批量执行：Excel 每一行 → 一个 Word 文档（可选刷新 Word 域）。"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Callable

from .docx_io import generate_docx
from .errors import EwordError
from .excel_io import load_rows, prepare_fields
from .naming import generate_filename, resolve_output_path
from .ole_refresh import refresh_ole_cache

Logger = Callable[[str], None]


def run_batch(
    *,
    excel_path: str | Path,
    template_path: str | Path,
    out_dir: str | Path,
    profile: dict[str, Any],
    rows: list[int] | None = None,
    conflict: str | None = None,
    refresh_ole: bool | None = None,
    log: Logger = print,
) -> dict[str, Any]:
    started = time.time()
    headers, all_rows, meta = load_rows(excel_path, profile)
    log(f"读取清单：{meta['rows']} 行（工作表 {meta['sheet']}，表头第 {meta['header_row']} 行）")

    target_rows = all_rows
    if rows:
        wanted = {int(r) for r in rows}
        target_rows = [r for r in all_rows if int(r.get("_row_no", 0)) in wanted]
        log(f"按行号筛选：{len(target_rows)} 行")

    output_cfg = profile.get("output", {})
    word_cfg = profile.get("word", {})
    strategy = str(conflict or output_cfg.get("conflict", "overwrite") or "overwrite")
    extension = str(output_cfg.get("extension", ".docx") or ".docx")
    if not extension.startswith("."):
        extension = "." + extension
    replace_placeholders = bool(word_cfg.get("enable_placeholder_replacement", True))
    replace_embedded = bool(word_cfg.get("replace_embedded_excel", True))
    do_refresh = bool(word_cfg.get("refresh_ole", False)) if refresh_ole is None else bool(refresh_ole)

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    template = Path(template_path)
    if not template.is_file():
        raise EwordError(f"Word 模板不存在: {template}", code="TEMPLATE_MISSING")

    records: list[dict[str, Any]] = []
    for row_number, row in enumerate(target_rows, start=1):
        started_row = time.time()
        record: dict[str, Any] = {
            "row": row.get("_row_no", ""),
            "file_name": "",
            "status": "failed",
            "elapsed": 0.0,
            "message": "",
            "embedded_total": 0,
            "embedded_changed": 0,
        }
        try:
            stem = generate_filename(row, profile, row_number)
            target, skipped = resolve_output_path(out_path, stem, extension, strategy)
            record["file_name"] = stem + extension
            if skipped:
                record.update({"status": "skipped", "message": "已存在，按策略跳过"})
                log(f"[{row_number}/{len(target_rows)}] 跳过已存在文件: {record['file_name']}")
                record["elapsed"] = round(time.time() - started_row, 2)
                records.append(record)
                continue

            assert target is not None
            fields = prepare_fields(row)
            log(f"[{row_number}/{len(target_rows)}] 正在生成: {record['file_name']}")
            generated = generate_docx(
                template,
                target,
                fields,
                replace_placeholders=replace_placeholders,
                replace_embedded_excel=replace_embedded,
            )
            record.update(
                {
                    "status": "ok",
                    "message": "",
                    "embedded_total": generated["embedded_total"],
                    "embedded_changed": generated["embedded_changed"],
                }
            )
            if do_refresh:
                ok, msg = refresh_ole_cache(target)
                if not ok:
                    record["message"] = msg
            log(f"  ✓ {record['file_name']}")
        except Exception as exc:  # 单行失败不拖垮整批
            if isinstance(exc, EwordError):
                record["message"] = f"[{exc.code}] {exc.message}"
            else:
                record["message"] = str(exc)
            log(f"  ✗ {record['file_name']} - {record['message']}")
        record["elapsed"] = round(time.time() - started_row, 2)
        records.append(record)

    ok_count = sum(1 for r in records if r["status"] == "ok")
    failed_count = sum(1 for r in records if r["status"] == "failed")
    skipped_count = sum(1 for r in records if r["status"] == "skipped")
    summary = {
        "total": len(records),
        "ok": ok_count,
        "failed": failed_count,
        "skipped": skipped_count,
        "elapsed": round(time.time() - started, 1),
        "out_dir": str(out_path.resolve()),
    }
    log(
        f"完成：共 {summary['total']} 行，成功 {ok_count}，失败 {failed_count}，"
        f"跳过 {skipped_count}，耗时 {summary['elapsed']}s"
    )
    return {
        "meta": meta,
        "headers": headers,
        "summary": summary,
        "records": records,
    }