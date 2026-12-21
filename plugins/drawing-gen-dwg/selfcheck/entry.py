#!/usr/bin/env python
"""自检统一协议入口（selfcheck-v1）：Excel 清单转 CAD 图（drawing-gen-dwg）。

注意：本插件依赖 Windows + 本机 AutoCAD COM；缺少环境时明确失败，不伪造成功。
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
    tool_id = str(manifest.get("id") or "drawing-gen-dwg")
    tool_version = str(manifest.get("version") or "0.1.0")
    py = sys.executable

    def failed(code: str, message: str, hint: str = "") -> int:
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
        if hint:
            result["error"]["hint"] = hint
        write_result(run_dir, result)
        sys.stderr.write(f"[selfcheck] {code}: {message}\n")
        return 2

    try:
        inputs = payload_in.get("inputs") or {}
        options = payload_in.get("options") or {}
        excel_file = inputs.get("excelFile") or {}
        excel_path = Path(str(excel_file.get("path") or ""))
        if not excel_path.is_file():
            return failed("INVALID_INPUT", f"Excel 清单不存在或不可读：{excel_path}")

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
        profile = json.loads(profile_path.read_text(encoding="utf-8"))

        templates_dir = ""
        templates_input = inputs.get("templatesDir") or {}
        if templates_input.get("path"):
            templates_dir = str(templates_input["path"])
        elif profile.get("template", {}).get("dir"):
            templates_dir = str(profile["template"]["dir"])
        if not templates_dir or not Path(templates_dir).is_dir():
            return failed("TEMPLATE_DIR_MISSING", f"DWG 模板目录不存在：{templates_dir or '未配置'}")

        output_dir = Path(str(payload_in.get("outputDir") or (run_dir / "outputs")))
        output_dir.mkdir(parents=True, exist_ok=True)

        events.emit("reading_input", f"读取清单 {excel_path.name} 与模板目录", progress=10)
        events.emit("matching_files", "检查 AutoCAD COM 与模板环境", progress=20)
        doctor = subprocess.run(
            [py, str(PLUGIN_ROOT / "scripts" / "drawing_gen.py"), "doctor", "--profile", str(profile_path), "--templates", templates_dir],
            cwd=str(PLUGIN_ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        try:
            doc_report = json.loads((doctor.stdout or "").strip()) if (doctor.stdout or "").strip() else {}
        except json.JSONDecodeError:
            doc_report = {}
        if doctor.returncode != 0 or not doc_report.get("ok", False):
            failed_checks = [c for c in doc_report.get("checks", []) if not c.get("ok")]
            detail = "；".join(f"{c.get('name')}: {c.get('detail')}" for c in failed_checks) or (doctor.stderr or "环境体检失败")
            code = "ENV_MISSING"
            if any("win32" in str(c.get("name", "")) for c in failed_checks):
                code = "ENV_MISSING"
            elif any("模板目录" in str(c.get("name", "")) for c in failed_checks):
                code = "TEMPLATE_DIR_MISSING"
            return failed(code, f"环境体检未通过：{detail}", hint="需要 Windows + 已安装 AutoCAD + pywin32/openpyxl")

        command = [
            py,
            str(PLUGIN_ROOT / "scripts" / "drawing_gen.py"),
            "run",
            "--excel", str(excel_path),
            "--templates", templates_dir,
            "--profile", str(profile_path),
            "--out", str(output_dir),
            "--json",
        ]
        if options.get("overwrite") is True:
            command.append("--overwrite")
        if options.get("refreshTemplates") is True:
            command.append("--refresh-templates")

        events.emit("checking", "扫描模板并制定出图计划", progress=35)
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

        summary = core.get("summary") or {}
        total = int(summary.get("total", 0) or 0)
        ok_count = int(summary.get("ok", 0) or 0)
        failed_count = int(summary.get("failed", 0) or 0)
        skipped_count = int(summary.get("skipped", 0) or 0)

        issues: list[dict[str, Any]] = []
        for err in core.get("errors") or []:
            issues.append({
                "id": f"preflight-{err.get('row', '')}-{err.get('code', '')}",
                "code": str(err.get("code") or "PREFLIGHT_ERROR"),
                "severity": "error",
                "title": str(err.get("message") or err.get("code") or "预检错误"),
                "detail": f"模板：{err.get('template', '')}；图号：{err.get('drawing_no', '')}".strip("；"),
                "drawingNo": str(err.get("drawing_no") or ""),
                "fileName": str(err.get("template") or ""),
            })
        for fail in core.get("failures") or []:
            issues.append({
                "id": f"fail-{fail.get('row', '')}-{fail.get('out_name', '')}",
                "code": str(fail.get("code") or "DRAWING_FAILED"),
                "severity": "error",
                "title": f"生成失败：{fail.get('out_name') or fail.get('drawing_no') or ''}",
                "detail": str(fail.get("error") or ""),
                "drawingNo": str(fail.get("drawing_no") or ""),
                "fileName": str(fail.get("out_name") or ""),
            })
        # 读取核心摘要里的 warnings（忽略目录行跳过提示）
        summary_path = Path(str(core.get("json") or (output_dir / "生成摘要.json")))
        if summary_path.is_file():
            try:
                full = json.loads(summary_path.read_text(encoding="utf-8"))
                for w in full.get("warnings") or []:
                    code = str(w.get("code") or "")
                    if code == "TM_ROW_SKIPPED":
                        continue
                    issues.append({
                        "id": f"warn-{w.get('row', '')}-{code}",
                        "code": code or "WARNING",
                        "severity": "warning",
                        "title": str(w.get("message") or code),
                        "detail": f"模板：{w.get('template', '')}；图号：{w.get('drawing_no', '')}".strip("；"),
                        "drawingNo": str(w.get("drawing_no") or ""),
                    })
            except (OSError, json.JSONDecodeError):
                pass

        if proc.returncode == 2 or (ok_count == 0 and (failed_count > 0 or core.get("ok") is False)):
            status = "failed"
        elif failed_count == 0:
            status = "succeeded"
        elif ok_count > 0:
            status = "warning"
        else:
            status = "failed"

        headline = f"成功生成 {ok_count} 份 DWG · 失败 {failed_count} 份"
        if skipped_count:
            headline += f" · 跳过 {skipped_count} 份"
        headline += "（试运行，需人工复核）" if status != "failed" else ""

        metrics = [
            {"key": "total", "label": "计划总张数", "value": total, "unit": "张"},
            {"key": "ok", "label": "成功", "value": ok_count, "unit": "张"},
            {"key": "failed", "label": "失败", "value": failed_count, "unit": "张"},
            {"key": "skipped", "label": "跳过", "value": skipped_count, "unit": "张"},
        ]

        events.emit("generating_outputs", f"已生成 {ok_count} 份 DWG 图纸", progress=88)
        events.emit("writing_record", "写入生成报告与运行留痕", progress=95)

        artifacts: list[dict[str, Any]] = []
        dwg_names: set[str] = set()
        # 生成的 DWG 文件：优先从生成明细.jsonl 读取 status=ok 的记录
        detail_path = output_dir / "生成明细.jsonl"
        if detail_path.is_file():
            try:
                for line in detail_path.read_text(encoding="utf-8").splitlines():
                    if not line.strip():
                        continue
                    rec = json.loads(line)
                    if rec.get("status") == "ok" and rec.get("out_name"):
                        dwg_names.add(str(rec["out_name"]))
            except (OSError, json.JSONDecodeError):
                pass
        if not dwg_names:
            # 全部跳过（已存在）时，明细为空；列出输出目录现有 DWG
            dwg_names = {p.name for p in output_dir.glob("*.dwg")}
        for idx, name in enumerate(sorted(dwg_names, key=str.lower)):
            item = make_artifact(
                "dwg", name, output_dir / name,
                artifact_id=f"dwg-{idx + 1}",
                primary=False, mime="application/acad",
            )
            if item is not None:
                artifacts.append(item)
        report_path = Path(str(core.get("report") or (output_dir / "生成报告.xlsx")))
        for item in (
            make_artifact("report", report_path.name, report_path, "report", primary=True,
                          mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            make_artifact("log", summary_path.name, summary_path, "summary_json", mime="application/json"),
            make_artifact("log", detail_path.name, detail_path, "detail_jsonl", mime="application/x-ndjson"),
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
            "warnings": ["Excel 清单转 CAD 图当前为收尾中 · 试运行，生成结果需人工复核"] if status != "failed" else [],
        }
        if status == "failed":
            result["error"] = {
                "code": "CORE_FAILED" if proc.returncode == 2 else "DRAWING_FAILED",
                "message": f"出图失败 {failed_count} 份；{issues[0]['title'] if issues else '请查看日志'}",
            }
        write_result(run_dir, result)
        events.emit("done", headline, progress=100, payload={"status": status, "issueCount": len(issues)})
        print(json.dumps({"status": status, "issueCount": len(issues), "headline": headline, "artifacts": len(artifacts)}, ensure_ascii=False))
        return 0 if status in ("succeeded", "warning") else 2
    except Exception as exc:
        return failed("PLUGIN_CRASH", str(exc))


if __name__ == "__main__":
    raise SystemExit(main())