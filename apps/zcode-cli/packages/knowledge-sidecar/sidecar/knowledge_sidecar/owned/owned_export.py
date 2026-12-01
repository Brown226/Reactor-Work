"""Export one owned knowledge base as a portable zip.

v1 is a backup/inspection bundle, not an import format: it keeps original blobs
when available, falls back to reconstructed Markdown, and copies extracted
assets. The zip is written under ``<kb_dir>/exports/`` so the gateway can stream
the file directly instead of pushing base64 through the JSON-RPC line limit.
"""

from __future__ import annotations

import json
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from knowledge_sidecar.owned import blob_store, service as svc
from knowledge_sidecar.owned.kb_conn import db_for_kb, kb_dir_for_kb
from knowledge_sidecar.store import StorageError

EXPORT_MAX_BYTES = 512 * 1024 * 1024
EXPORT_KEEP_HOURS = 24


def _safe_component(value: Any, fallback: str) -> str:
    text = str(value or "").replace("\\", "/").strip().strip("/")
    parts = [part for part in text.split("/") if part and part not in (".", "..")]
    return "/".join(parts) or fallback


def _require(params: dict[str, Any], key: str) -> str:
    value = str(params.get(key) or "").strip()
    if not value:
        raise StorageError("MISSING_PARAM", f"{key} 不能为空")
    return value


def _cleanup_old_exports(export_dir: Path) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=EXPORT_KEEP_HOURS)
    try:
        for path in export_dir.glob("*.zip"):
            if datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc) < cutoff:
                path.unlink(missing_ok=True)
    except OSError:
        pass


def export_base(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    base = svc.get_base(kb_id)
    if not base:
        raise StorageError("KB_NOT_FOUND", f"知识库不存在：{kb_id}")
    docs = svc.list_documents(kb_id)
    folders = svc.list_folders(kb_id)
    export_dir = kb_dir_for_kb(kb_id) / "exports"
    export_dir.mkdir(parents=True, exist_ok=True)
    _cleanup_old_exports(export_dir)

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    base_name = _safe_component(base.get("name"), kb_id)
    file_name = f"{base_name}-{stamp}.zip"
    zip_path = export_dir / file_name
    manifest_docs: list[dict[str, Any]] = []
    used: set[str] = set()

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for doc in docs:
            doc_id = str(doc.get("id") or "")
            if not doc_id:
                continue
            folder = _safe_component(doc.get("folderPath"), "")
            file_name_for_doc = _safe_component(
                doc.get("fileName") or doc.get("title"),
                f"{doc_id}.md",
            )
            arc_name = f"{folder}/{file_name_for_doc}".lstrip("/")
            counter = 2
            while arc_name in used:
                stem = Path(file_name_for_doc).stem
                suffix = Path(file_name_for_doc).suffix
                arc_name = f"{folder}/{stem}-{counter}{suffix}".lstrip("/")
                counter += 1
            used.add(arc_name)

            source = "file"
            file_info = svc.resolve_document_file(doc_id)
            if file_info and Path(file_info["path"]).is_file():
                archive.write(file_info["path"], f"files/{arc_name}")
            else:
                source = "markdown"
                content = svc.get_document_content(doc_id, max_chars=2_000_000) or {}
                text = content.get("content") if isinstance(content, dict) else ""
                md_name = arc_name
                if not md_name.lower().endswith((".md", ".markdown", ".txt")):
                    md_name = f"{Path(arc_name).stem}.md"
                archive.writestr(f"documents/{md_name}", str(text or ""))

            with db_for_kb(kb_id) as conn:
                asset_rows = conn.execute(
                    "SELECT id, blob_path FROM kb_assets WHERE doc_id=?",
                    (doc_id,),
                ).fetchall()
            for asset in asset_rows:
                try:
                    asset_path = blob_store.resolve_blob(
                        str(asset["blob_path"]), kb_id=kb_id
                    )
                except (OSError, ValueError):
                    continue
                if asset_path.is_file():
                    archive.write(
                        asset_path,
                        f"assets/{doc_id}/{_safe_component(asset_path.name, str(asset['id']))}",
                    )

            manifest_docs.append(
                {
                    "docId": doc_id,
                    "title": doc.get("title") or "",
                    "fileName": doc.get("fileName") or "",
                    "folderPath": doc.get("folderPath") or "",
                    "tags": doc.get("tags") or [],
                    "parseStatus": doc.get("parseStatus") or "unknown",
                    "source": source,
                }
            )

        manifest = {
            "formatVersion": 1,
            "exportedAt": datetime.now(timezone.utc).isoformat(),
            "base": {
                "id": base.get("id"),
                "name": base.get("name"),
                "description": base.get("description") or "",
                "embeddingModel": base.get("embeddingModel") or "",
                "createdAt": base.get("createdAt"),
                "updatedAt": base.get("updatedAt"),
            },
            "folders": folders,
            "documents": manifest_docs,
        }
        archive.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, indent=2),
        )
        archive.writestr(
            "README.md",
            "\n".join(
                [
                    f"# {base.get('name') or kb_id} · 知识库导出",
                    "",
                    "这是 Reactor 本地知识库的离线备份包：",
                    "",
                    "- `manifest.json`：库、文件夹与文档元数据（含标签）",
                    "- `files/`：原始文档（有原始 blob 时）",
                    "- `documents/`：没有原始文件时的正文 Markdown",
                    "- `assets/`：从正文抽取的图片资产",
                    "",
                    "v1 暂不支持一键导入；可用「选择本地文件夹」把 files/ 重新导入。",
                ]
            ),
        )

    size = zip_path.stat().st_size
    if size > EXPORT_MAX_BYTES:
        zip_path.unlink(missing_ok=True)
        raise StorageError("EXPORT_TOO_LARGE", "导出包超过 512MB 上限")
    return {"path": str(zip_path), "fileName": file_name, "sizeBytes": size}


__all__ = ["export_base"]
