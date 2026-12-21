#!/usr/bin/env python
"""自检统一协议入口（selfcheck-v1）：Excel 清单逐行生成 Word。"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parents[1]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class EventWriter:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.seq = 0
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            try:
                self.seq = sum(1 for line in self.path.read_text(encoding="utf-8").splitlines() if line.strip())
            except OSError:
                self.seq = 0

    def emit(self, stage: str, message: str, progress: int | None = None, level: str = "info", payload: dict[str, Any] | None = None) -> None:
        self.seq += 1
        item: dict[str, Any] = {
            "seq": self.seq,
            "at": now_iso(),
            "stage": stage,
            "level": level,
            "message": message,
        }
        if progress is not None:
            item["progress"] = max(0, min(100, int(progress)))
        if payload:
            item["payload"] = payload
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(item, ensure_ascii=False) + "\n")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def make_artifact(kind: str, label: str, path: Path, artifact_id: str, primary: bool = False, mime: str = "") -> dict[str, Any] | None:
    if not path.is_file():
        return None
    return {
        "id": artifact_id,
        "kind": kind,
        "label": label,
        "fileName": path.name,
        "path": str(path.resolve()),
        "mime": mime or "application/octet-stream",
        "sizeBytes": path.stat().st_size,
        "sha256": sha256_file(path),
        "primary": primary,
    }


def write_result(run_dir: Path, payload: dict[str, Any]) -> None:
    (run_dir / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    run_dir = Path(args.out).resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    events = EventWriter(run_dir / "events.jsonl")
    payload_in = json.loads(Path(args.input).read_text(encoding="utf-8"))
    manifest_path = PLUGIN_ROOT / "selfcheck.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    tool_id = str(manifest.get("id") or "excel-to-word")
    tool_version = str(manifest.get("version") or "0.1.0")
    py = sys.executable

    def failed(code: str, message: str) -> int:
        events.emit("writing_record", f"执行失败：{message}", progress=100, level="error", payload={"code": code})
        result = {
            "schemaVersion": "selfcheck-result-v1",
            "toolId": tool_id,
            "toolVersion": tool_version,
            "status": "failed",
            "summary": {"headline": f"执行失败：{message}", "issueCount": 0, "metrics": []},
            "issues": [],
            "artifacts": [],
            "error": {"code": code, "message": message},
        }
        write_result(run_dir, result)
        sys.stderr.write(f"[selfcheck] {code}: {message}\n")
        return 2

    try:
        inputs = payload_in.get("inputs") or {}
        options = payload_in.get("options") or {}
        excel_file = inputs.get("excelFile") or {}
        template_docx = inputs.get("templateDocx") or {}
        excel_path = Path(str(excel_file.get("path") or ""))
        template_path = Path(str(template_docx.get("path") or ""))
        if not excel_path.is_file():
            return failed("INVALID_INPUT", f"Excel 清单不存在或不可读：{excel_path}")
        if not template_path.is_file():
            return failed("INVALID_INPUT", f"Word 模板不存在或不可读：{template_path}")

        template_id = payload_in.get("templateId")
        resolved = payload_in.get("resolvedTemplate") or {}
        profile_path = Path(str(resolved.get("path") or ""))
        if not profile_path.is_file():
            templates = manifest.get("templates") or []
            match = next((t for t in templates if t.get("id") == template_id), None)
            if match is None and templates:
                match = templates[0]
            if match and match.get("path"):
                profile_path = PLUGIN_ROOT / str(match["path"])
        if not profile_path.is_file():
            return failed("INVALID_INPUT", f"找不到命名/规则 profile：{profile_path}")

        output_dir = Path(str(payload_in.get("outputDir") or (run_dir / "outputs")))
        output_dir.mkdir(parents=True, exist_ok=True)

        events.emit("reading_input", f"读取 {excel_path.name} 与模板 {template_path.name}", progress=15)
        events.emit("matching_files", "检查 Word 模板与占位符", progress=30)

        command = [
            py,
            str(PLUGIN_ROOT / "scripts" / "excel_to_word.py"),
            "run",
            "--excel", str(excel_path),
            "--template", str(template_path),
            "--out", str(output_dir),
            "--profile", str(profile_path),
            "--json",
        ]
        conflict = str(options.get("conflict", "") or "").strip().lower()
        if conflict in ("overwrite", "skip"):
            command.extend(["--conflict", conflict])
        if options.get("refreshOle") is True:
            command.append("--refresh-ole")
        rows = str(options.get("rows", "") or "").strip()
        if rows:
            command.extend(["--rows", rows])

        events.emit("checking", "逐行替换占位符与嵌入 Excel 内容", progress=45)
        started = time.time()
        proc = subprocess.run(
            command,
            cwd=str(PLUGIN_ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"},
        )
        elapsed = round(time.time() - started, 2)
        if proc.stderr:
            sys.stderr.write(proc.stderr)
        raw_text = (proc.stdout or "").strip()
        try:
            core = json.loads(raw_text) if raw_text else {}
        except json.JSONDecodeError:
            tail = raw_text[-1000:] if raw_text else ""
            return failed("PLUGIN_CRASH", f"核心输出不是合法 JSON（exit={proc.returncode}）：{tail or (proc.stderr or '')[-500:]}")

        if proc.returncode not in (0, 1):
            err = core.get("error") or {}
            message = str(err.get("message") if isinstance(err, dict) else err) or f"核心退出码 {proc.returncode}"
            code = str(err.get("code") if isinstance(err, dict) else "CORE_FAILED") or "CORE_FAILED"
            return failed(code, message)

        summary = core.get("summary") or {}
        total = int(summary.get("total", 0) or 0)
        ok_count = int(summary.get("ok", 0) or 0)
        failed_count = int(summary.get("failed", 0) or 0)
        skipped_count = int(summary.get("skipped", 0) or 0)
        records = core.get("records") or []

        issues: list[dict[str, Any]] = []
        for rec in records:
            if rec.get("status") == "failed":
                issues.append({
                    "id": f"row-{rec.get('row', '')}",
                    "code": "ROW_FAILED",
                    "severity": "error",
                    "title": f"生成失败：{rec.get('file_name') or ''}",
                    "detail": str(rec.get("message") or ""),
                    "fileName": str(rec.get("file_name") or ""),
                })

        if failed_count == 0:
            status = "succeeded"
        elif ok_count > 0:
            status = "warning"
        else:
            status = "failed"

        headline = f"成功生成 {ok_count} 份 Word · 失败 {failed_count} 份"
        if skipped_count:
            headline += f" · 跳过 {skipped_count} 份"
        if status != "failed":
            headline += "（试运行，需人工抽检）"

        metrics = [
            {"key": "total", "label": "清单行数", "value": total, "unit": "行"},
            {"key": "ok", "label": "成功", "value": ok_count, "unit": "份"},
            {"key": "failed", "label": "失败", "value": failed_count, "unit": "份"},
            {"key": "skipped", "label": "跳过", "value": skipped_count, "unit": "份"},
        ]

        events.emit("generating_outputs", f"已生成 {ok_count} 份 Word 文档", progress=88)
        events.emit("writing_record", "写入生成报告与运行留痕", progress=95)

        artifacts: list[dict[str, Any]] = []
        for idx, rec in enumerate(records):
            if rec.get("status") == "ok" and rec.get("file_name"):
                item = make_artifact(
                    "file", str(rec["file_name"]), output_dir / str(rec["file_name"]),
                    artifact_id=f"word-{idx + 1}",
                    mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
                if item is not None:
                    artifacts.append(item)
        report_path = Path(str(core.get("report") or (output_dir / "生成报告.xlsx")))
        summary_path = Path(str(core.get("json") or (output_dir / "生成摘要.json")))
        for item in (
            make_artifact("report", report_path.name, report_path, "report", primary=True,
                          mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            make_artifact("log", summary_path.name, summary_path, "summary_json", mime="application/json"),
        ):
            if item is not None:
                artifacts.append(item)

        result = {
            "schemaVersion": "selfcheck-result-v1",
            "toolId": tool_id,
            "toolVersion": tool_version,
            "status": status,
            "summary": {
                "headline": headline,
                "issueCount": len(issues),
                "metrics": metrics,
                "elapsedSeconds": elapsed,
                "trial": True,
            },
            "issues": issues,
            "artifacts": artifacts,
            "warnings": ["Excel 清单生成 Word 当前为试运行，生成结果需人工抽检"] if status != "failed" else [],
        }
        if status == "failed":
            result["error"] = {
                "code": "ROW_FAILED",
                "message": f"生成失败 {failed_count} 份；{issues[0]['title'] if issues else '请查看日志'}",
            }
        write_result(run_dir, result)
        events.emit("done", headline, progress=100, payload={"status": status, "issueCount": len(issues)})
        print(json.dumps({"status": status, "issueCount": len(issues), "headline": headline, "artifacts": len(artifacts)}, ensure_ascii=False))
        return 0 if status in ("succeeded", "warning") else 2
    except Exception as exc:
        return failed("PLUGIN_CRASH", str(exc))


if __name__ == "__main__":
    raise SystemExit(main())