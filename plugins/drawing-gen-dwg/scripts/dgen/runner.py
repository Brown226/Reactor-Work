"""执行层：在一个 AutoCAD COM 会话内串行出图，逐条记录结果。"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Callable

from .cad import CadSession
from .errors import DgenError

Logger = Callable[[str], None]


def _one(
    session: CadSession,
    task: dict[str, Any],
    profile: dict[str, Any],
) -> dict[str, Any]:
    started = time.time()
    record = {
        "row": task["row"],
        "drawing_no": task["drawing_no"],
        "out_name": task["out_name"],
        "template_name": task["template_name"],
        "sheet_index": task["sheet_index"],
        "sheet_total": task["sheet_total"],
        "status": "failed",
        "elapsed": 0.0,
        "error": "",
    }
    try:
        result = session.fill_one(
            task["template"],
            task["out_path"],
            task["params"],
            block=profile["template"].get("block", "标题栏"),
            dimscale=task["info"].get("scale"),
        )
        record.update(
            {
                "status": "ok",
                "blocks": result["blocks"],
                "attrs": result["attrs"],
                "error": "",
            }
        )
    except DgenError as exc:
        record.update({"status": "failed", "error": exc.message, "code": exc.code})
    except Exception as exc:  # pragma: no cover - 兜底，避免一行炸掉整批
        record.update({"status": "failed", "error": str(exc), "code": "UNEXPECTED"})
    record["elapsed"] = round(time.time() - started, 2)
    return record


def execute(
    plan: dict[str, Any],
    profile: dict[str, Any],
    *,
    log: Logger = print,
    jsonl_path: str | Path | None = None,
    keep_session: bool = False,
) -> dict[str, Any]:
    tasks = [t for t in plan["tasks"] if not t["skip"]]
    records: list[dict[str, Any]] = []
    started = time.time()

    session: CadSession | None = None
    try:
        session = CadSession(visible=False)
        log(f"已连接 AutoCAD（会话复用，串行处理 {len(tasks)} 张）")
        for task in tasks:
            record = _one(session, task, profile)
            records.append(record)
            _log_one(record, log)
    finally:
        if session is not None and not keep_session:
            session.close()

    ok = sum(1 for r in records if r["status"] == "ok")
    failed = len(records) - ok
    summary = {
        "total": len(records),
        "ok": ok,
        "failed": failed,
        "skipped": len(plan.get("tasks", [])) - len(tasks),
        "elapsed": round(time.time() - started, 1),
        "out_dir": plan.get("out_dir", ""),
    }

    if jsonl_path:
        path = Path(jsonl_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as handle:
            for record in records:
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")

    log(
        "完成：共 {total} 张，成功 {ok}，失败 {failed}，跳过 {skipped}，耗时 {elapsed}s".format(
            **summary
        )
    )
    return {"summary": summary, "records": records}


def _log_one(record: dict[str, Any], log: Logger) -> None:
    mark = "✓" if record["status"] == "ok" else "✗"
    name = record["out_name"]
    if record["status"] == "ok":
        log(f"  {mark} {name}（{record['elapsed']}s）")
    else:
        log(f"  {mark} {name} - {record.get('error', '')}")