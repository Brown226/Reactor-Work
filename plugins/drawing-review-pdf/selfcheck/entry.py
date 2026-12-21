#!/usr/bin/env python
"""自检统一协议入口（selfcheck-v1）：PDF 签字比对。

由 Reactor 自检中心 / runner 调用：
    python selfcheck/entry.py --input <runDir>/input.json --out <runDir> --json

职责：把标准 input.json 转成原 [scripts/drawing_review.py] 命令，写事件流
events.jsonl，并把核心 JSON 输出转换为标准 result.json。
"""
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
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))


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


def dir_summary(path: Path) -> tuple[int, int, str]:
    files = sorted(p for p in path.rglob("*") if p.is_file())
    total_size = sum(p.stat().st_size for p in files)
    h = hashlib.sha256()
    for p in files:
        rel = p.relative_to(path).as_posix()
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        h.update(sha256_file(p).encode("ascii"))
        h.update(b"\n")
    return len(files), total_size, h.hexdigest()


def artifact(kind: str, label: str, path: Path, *, artifact_id: str, primary: bool = False, mime: str = "") -> dict[str, Any] | None:
    if not path.exists():
        return None
    if path.is_dir():
        count, size, digest = dir_summary(path)
        return {
            "id": artifact_id,
            "kind": kind,
            "label": label,
            "fileName": path.name,
            "path": str(path.resolve()),
            "mime": "inode/directory",
            "sizeBytes": size,
            "sha256": digest,
            "itemCount": count,
            "primary": primary,
        }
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


def issue_from_result(row: dict[str, Any]) -> dict[str, Any] | None:
    verdict = str(row.get("verdict", "")).strip()
    error = str(row.get("error", "")).strip()
    if verdict == "✓" and not error:
        return None
    code = error
    if not code:
        mapping = {"✗": "SIZE_MISMATCH", "缺失": "MISSING_PDF", "未识别": "UNKNOWN_SIZE", "读取失败": "READ_FAILED", "源图幅缺失": "SOURCE_SIZE_BLANK"}
        code = mapping.get(verdict, "ISSUE")
    title = ""
    detail = str(row.get("note") or "")
    severity = "error"
    if code == "SIZE_MISMATCH":
        title = f"图幅不一致：源图 {row.get('source_sheet') or '未知'}，PDF 为 {row.get('pdf_sheet') or '未知'}"
        parts = []
        if row.get("diff_w_mm") is not None:
            parts.append(f"宽差 {row.get('diff_w_mm')}mm")
        if row.get("diff_h_mm") is not None:
            parts.append(f"高差 {row.get('diff_h_mm')}mm")
        if row.get("suggestion"):
            parts.append(str(row.get("suggestion")))
        detail = "；".join(parts)
    elif code == "MISSING_PDF":
        title = f"签字清单缺失：{row.get('drawing_no') or row.get('pdf_name') or ''}"
    elif code == "UNKNOWN_SIZE":
        title = f"无法识别图幅：{row.get('pdf_name') or row.get('drawing_no') or ''}"
        severity = "warning"
    elif code == "READ_FAILED":
        title = f"PDF 读取失败：{row.get('pdf_name') or row.get('drawing_no') or ''}"
        if row.get("suggestion"):
            detail = str(row.get("suggestion"))
    elif code == "SOURCE_SIZE_BLANK":
        title = f"源图幅缺失：{row.get('drawing_no') or ''}"
        severity = "warning"
    else:
        title = f"{verdict or '问题'}：{row.get('drawing_no') or row.get('pdf_name') or ''}"
    return {
        "id": f"row-{row.get('index', '')}",
        "code": code,
        "severity": severity,
        "title": title,
        "detail": detail,
        "fileName": row.get("pdf_name") or "",
        "drawingNo": row.get("drawing_no") or "",
        "page": 1,
        "annotation": None,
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

    tool_id = str(manifest.get("id") or "drawing-review-pdf")
    tool_version = str(manifest.get("version") or "0.2.0")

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
        checklist = inputs.get("checklistFile") or {}
        pdf_dir = inputs.get("pdfDir") or {}
        checklist_path = Path(str(checklist.get("path") or ""))
        pdf_dir_path = Path(str(pdf_dir.get("path") or ""))
        if not checklist_path.is_file():
            return failed("INVALID_INPUT", f"图纸清单不存在或不可读：{checklist_path}")
        if not pdf_dir_path.is_dir():
            return failed("INVALID_INPUT", f"PDF 目录不存在：{pdf_dir_path}")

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
            return failed("INVALID_INPUT", f"找不到规则模板 profile：{profile_path}")

        output_dir = Path(str(payload_in.get("outputDir") or (run_dir / "outputs")))
        output_dir.mkdir(parents=True, exist_ok=True)

        events.emit("reading_input", "读取图纸清单与 PDF 目录", progress=10)
        events.emit("matching_files", f"准备核对 {pdf_dir_path.name} 中的 PDF 图纸", progress=30)

        command = [
            sys.executable,
            str(PLUGIN_ROOT / "scripts" / "drawing_review.py"),
            "run",
            "--excel", str(checklist_path),
            "--pdf-dir", str(pdf_dir_path),
            "--out", str(output_dir),
            "--profile", str(profile_path),
            "--json",
        ]
        if options.get("stampPdf") is False:
            command.append("--no-stamp")
        if options.get("forceStamp") is True:
            command.append("--force-stamp")

        events.emit("checking", "核对图幅并匹配签字清单", progress=50)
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
            return failed("PLUGIN_CRASH", f"核心输出不是合法 JSON（exit={proc.returncode}）：{tail or proc.stderr[-500:]}")

        if proc.returncode not in (0, 1):
            message = str(core.get("error") or core.get("message") or f"核心退出码 {proc.returncode}")
            return failed("CORE_FAILED", message)

        results = core.get("results") or []
        issues = [i for i in (issue_from_result(row) for row in results) if i]
        if int(core.get("stamp_failed", 0) or 0) > 0:
            issues.append({
                "id": "stamp-failed",
                "code": "STAMP_FAILED",
                "severity": "warning",
                "title": f"{core.get('stamp_failed')} 份 PDF 签字框生成失败",
                "detail": "请查看日志与输出目录",
                "page": 1,
                "annotation": None,
            })

        total = int(core.get("total", 0) or 0)
        matched = int(core.get("matched", 0) or 0)
        size_match = int(core.get("size_match", 0) or 0)
        size_mismatch = int(core.get("size_mismatch", 0) or 0)
        missing = int(core.get("missing", 0) or 0)
        unknown_size = int(core.get("unknown_size", 0) or 0)
        read_failed = int(core.get("read_failed", 0) or 0)
        blank_source = int(core.get("blank_source", 0) or 0)
        stamped = int(core.get("stamped", 0) or 0)

        headline_parts = [f"{matched} 份清单匹配", f"{size_mismatch} 份图幅差异", f"{stamped} 份签字 PDF"]
        if missing:
            headline_parts.append(f"{missing} 份缺失")
        if read_failed:
            headline_parts.append(f"{read_failed} 份读取失败")
        if unknown_size:
            headline_parts.append(f"{unknown_size} 份图幅未识别")
        if blank_source:
            headline_parts.append(f"{blank_source} 份源图幅缺失")
        headline = " · ".join(headline_parts)

        metrics = [
            {"key": "total", "label": "清单总数", "value": total, "unit": "份"},
            {"key": "matched", "label": "匹配 PDF", "value": matched, "unit": "份"},
            {"key": "sizeMatch", "label": "图幅一致", "value": size_match, "unit": "份"},
            {"key": "sizeMismatch", "label": "图幅差异", "value": size_mismatch, "unit": "份"},
            {"key": "stamped", "label": "签字 PDF", "value": stamped, "unit": "份"},
        ]
        if missing:
            metrics.append({"key": "missing", "label": "缺失", "value": missing, "unit": "份"})
        if read_failed:
            metrics.append({"key": "readFailed", "label": "读取失败", "value": read_failed, "unit": "份"})
        if unknown_size:
            metrics.append({"key": "unknownSize", "label": "图幅未识别", "value": unknown_size, "unit": "份"})
        if blank_source:
            metrics.append({"key": "blankSource", "label": "源图幅缺失", "value": blank_source, "unit": "份"})

        events.emit("generating_outputs", f"已生成 {stamped} 份签字 PDF 与对比报告", progress=85)
        events.emit("writing_record", "写入对比报告与运行留痕", progress=95)

        artifacts: list[dict[str, Any]] = []
        report = Path(str(core.get("report") or (output_dir / "对比结果.xlsx")))
        signed_dir = Path(str(core.get("signed_dir") or (output_dir / "签字PDF")))
        manifest_file = Path(str(core.get("manifest") or (output_dir / "run.json")))
        for item in (
            artifact("report", report.name, report, artifact_id="report", primary=True,
                     mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            artifact("signed_pdf", f"签字 PDF（{stamped} 份）", signed_dir, artifact_id="signed_pdfs", mime="inode/directory"),
            artifact("log", "run.json", manifest_file, artifact_id="run_json", mime="application/json"),
        ):
            if item is not None:
                artifacts.append(item)

        status = "succeeded"
        if read_failed > 0 or int(core.get("stamp_failed", 0) or 0) > 0 or int(core.get("stamp_skipped", 0) or 0) > 0:
            status = "warning"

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
            },
            "issues": issues,
            "artifacts": artifacts,
            "warnings": [],
        }
        write_result(run_dir, result)
        events.emit("done", headline, progress=100, payload={"status": status, "issueCount": len(issues)})
        print(json.dumps({"status": status, "issueCount": len(issues), "headline": headline, "artifacts": len(artifacts)}, ensure_ascii=False))
        return 0
    except Exception as exc:  # 兜底：入口异常也要写 result.json
        return failed("PLUGIN_CRASH", str(exc))


if __name__ == "__main__":
    raise SystemExit(main())