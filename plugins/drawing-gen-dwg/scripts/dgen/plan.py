"""计划层：不碰 CAD，只算「该生成什么、能不能生成」。

plan 是 run 的前置闸门：预检不过就不启动 AutoCAD COM 会话，
避免跑到一半才发现缺模板或缺列。
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

from .attrs import build_params, output_stem, template_name
from .cad import TemplateInfo
from .templates import resolve_template


def _count_sheets(row: dict[str, str]) -> int:
    raw = (row.get("张数", "") or "").strip()
    if not raw:
        return 1
    try:
        value = int(float(raw))
    except ValueError:
        return 1
    return max(1, value)


def build_plan(
    rows: list[dict[str, str]],
    profile: dict[str, Any],
    index: dict[str, TemplateInfo],
    *,
    out_dir: str | Path,
    only_rows: list[int] | None = None,
    skip_existing: bool = True,
) -> dict[str, Any]:
    block = profile["template"].get("block", "标题栏")
    conflict = profile["output"].get("conflict", "skip")
    out_path = Path(out_dir)

    tasks: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    seen_names: dict[str, str] = {}

    selected = rows
    if only_rows:
        wanted = set(only_rows)
        selected = [r for r in rows if int(r.get("_row_no", "0") or 0) in wanted]

    total_sheets = 0
    tm_skipped = 0
    non_attr_keys = {"_row_no", "外部编码", "版本", "图纸状态", "图纸方向", "张数"}
    for row in selected:
        row_no = row.get("_row_no", "")
        drawing_no = row.get("图号", "")
        tmpl_name = template_name(row, profile)
        info = resolve_template(index, tmpl_name)
        count = _count_sheets(row)

        is_tm_row = (drawing_no or "").strip().upper().endswith("-TM")
        if is_tm_row and (info is None or info.error):
            # 目录图行（图号以 -TM 结尾）由 tm 子命令生成目录 Excel；
            # 只有确实存在对应 DWG 模板时才按普通图纸出图，否则不记为错误。
            tm_skipped += 1
            warnings.append(
                {
                    "code": "TM_ROW_SKIPPED",
                    "row": row_no,
                    "drawing_no": drawing_no,
                    "template": tmpl_name,
                    "message": "目录图行由 tm 子命令生成，DWG 出图跳过",
                }
            )
            continue

        total_sheets += count

        if info is None:
            errors.append(
                {
                    "code": "TEMPLATE_MISSING",
                    "row": row_no,
                    "drawing_no": drawing_no,
                    "template": tmpl_name,
                    "message": f"找不到模板 {tmpl_name}",
                }
            )
            continue

        if info.error:
            errors.append(
                {
                    "code": "TEMPLATE_UNREADABLE",
                    "row": row_no,
                    "drawing_no": drawing_no,
                    "template": tmpl_name,
                    "message": f"模板无法解析: {info.error}",
                }
            )
            continue

        if not info.has_block(block):
            errors.append(
                {
                    "code": "BLOCK_MISSING",
                    "row": row_no,
                    "drawing_no": drawing_no,
                    "template": tmpl_name,
                    "message": f"模板里没有块「{block}」",
                    "detail": {"blocks": sorted(info.blocks)},
                }
            )
            continue

        available = set(info.attrs(block))
        for idx in range(1, count + 1):
            params, info_extra = build_params(row, profile, index=idx, total=count)
            stem = output_stem(row, profile, index=idx, total=count)
            target = out_path / f"{stem}.dwg"

            missing = sorted(set(params) - non_attr_keys - available)
            if missing:
                warnings.append(
                    {
                        "code": "ATTR_NOT_IN_TEMPLATE",
                        "row": row_no,
                        "drawing_no": drawing_no,
                        "template": tmpl_name,
                        "message": f"模板缺属性: {'、'.join(missing)}",
                        "detail": {"missing": missing},
                    }
                )

            if info_extra.get("revision_overflow"):
                warnings.append(
                    {
                        "code": "REVISION_OVERFLOW",
                        "row": row_no,
                        "drawing_no": drawing_no,
                        "template": tmpl_name,
                        "message": f"版本 {info_extra['revision']} 超出模板的版本属性数",
                    }
                )

            if len(row.get("外部编码", "")) > int(
                profile["attributes"].get("external_code", {}).get("width", 19)
            ):
                warnings.append(
                    {
                        "code": "CODE_TOO_LONG",
                        "row": row_no,
                        "drawing_no": drawing_no,
                        "message": "外部编码超出拆位宽度，多余字符会被截断",
                    }
                )

            if stem.lower() in seen_names:
                errors.append(
                    {
                        "code": "OUTPUT_DUP",
                        "row": row_no,
                        "drawing_no": drawing_no,
                        "message": f"输出重名: {stem}.dwg 与第 {seen_names[stem.lower()]} 行冲突",
                    }
                )
                continue
            seen_names[stem.lower()] = row_no

            exists = target.exists()
            skip = bool(exists and skip_existing and conflict == "skip")

            tasks.append(
                {
                    "row": row_no,
                    "drawing_no": drawing_no,
                    "external_code": row.get("外部编码", ""),
                    "revision": row.get("版本", ""),
                    "sheet_size": row.get("图幅", ""),
                    "template": str(info.path),
                    "template_name": tmpl_name,
                    "sheet_index": idx,
                    "sheet_total": count,
                    "out_name": f"{stem}.dwg",
                    "out_path": str(target),
                    "exists": exists,
                    "skip": skip,
                    "warn_missing": missing,
                    "params": params,
                    "info": info_extra,
                }
            )

    planned = [t for t in tasks if not t["skip"]]
    skipped = [t for t in tasks if t["skip"]]
    row_count = len(selected) - tm_skipped

    return {
        "out_dir": str(out_path.resolve()),
        "block": block,
        "rows": row_count,
        "sheets": total_sheets,
        "tasks": tasks,
        "planned": len(planned),
        "skipped": len(skipped),
        "errors": errors,
        "warnings": warnings,
        "summary": {
            "rows": row_count,
            "sheets": total_sheets,
            "to_generate": len(planned),
            "skip_existing": len(skipped),
            "errors": len(errors),
            "warnings": len(warnings),
            "templates_used": len({t["template_name"] for t in tasks}),
            "tm_rows_skipped": tm_skipped,
        },
        "error_codes": dict(Counter(e["code"] for e in errors)),
        "warning_codes": dict(Counter(w["code"] for w in warnings)),
    }