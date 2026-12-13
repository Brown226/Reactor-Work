"""RPC 外观层：把 EvoFlow 的完整 service API 暴露给 Node 侧。

> **来源**：方法签名对照 EvoFlow `owned/service.py`（3320 行，76 个函数）+
> `owned/wiki.py` + `owned/kg.py`。本文件只做**参数搬运与错误归一化**，
> 业务逻辑一行不写 —— 全部转调移植过来的实现。

## 为什么要有这一层

移植过来的 service 直接用 Python 关键字参数 + dict，而 RPC 传进来的是
`dict[str, Any]`。中间需要一个薄适配：把 `params.get("kbId")` 喂给
`list_documents(kb_id)` 这类调用，同时把 `ValueError` / `StorageError`
统一成带 `code` 的错误，让 Node 侧能区分「库不存在」和「参数错了」。

## 为什么不直接改 service.py

改了它，将来再同步 EvoFlow 更新就会冲突。保持移植代码**原样**，
适配放在这一层，是这类「外来代码接入」的标准做法。
"""

from __future__ import annotations

import base64
import logging
import mimetypes
import os
from typing import Any

from . import kg as kg_store
from . import service as svc
from . import wiki as wiki_store
from .assets import get_asset
from .blob_store import resolve_blob
from knowledge_sidecar.store import StorageError

logger = logging.getLogger("knowledge_sidecar.owned_api")


def _require(params: dict[str, Any], key: str) -> str:
    value = str(params.get(key) or "").strip()
    if not value:
        raise StorageError("MISSING_PARAM", f"{key} 不能为空")
    return value


def _safe_path(params: dict[str, Any], key: str) -> str:
    """文件夹路径校验：拒绝 `..` / `.` / 空段 / 绝对路径。

    sidecar 的文件夹是**逻辑路径**（存进 kb_documents.folder_path），不是真实
    文件系统路径，所以理论上穿越不了。但它会被拼进 `<kb>/blobs/<doc>/...`
    这类真实路径，且前端展示时会当地址用 —— 放行 `..` 等于给未来的路径
    拼接留后门。在入口挡掉最省事。
    """
    raw = str(params.get(key) or "").replace("\\", "/").strip().strip("/")
    if raw:
        for part in raw.split("/"):
            if part in ("", ".", ".."):
                raise StorageError("INVALID_PATH", f"非法文件夹路径：{raw}")
    return raw


def _opt(params: dict[str, Any], key: str, default: str = "") -> str:
    value = params.get(key)
    return default if value is None else str(value)


def _int(params: dict[str, Any], key: str, default: int) -> int:
    raw = params.get(key)
    if raw is None or raw == "":
        return default
    try:
        return int(raw)
    except (TypeError, ValueError) as exc:
        raise StorageError("INVALID_PARAM", f"{key} 必须是整数") from exc


def _bool(params: dict[str, Any], key: str, default: bool = False) -> bool:
    raw = params.get(key)
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


# ── 库（base）────────────────────────────────────────────────────────────


def list_bases(_params: dict[str, Any]) -> dict[str, Any]:
    return {"bases": svc.list_bases()}


def create_base(params: dict[str, Any]) -> dict[str, Any]:
    payload = {
        "name": _require(params, "name"),
        "description": _opt(params, "description"),
    }
    for key in (
        "embeddingModel",
        "embeddingDim",
        "contentMode",
        "chunkSize",
        "chunkOverlap",
        "chunkStrategy",
        "vectorEnabled",
        "keywordEnabled",
        "summaryEnabled",
        "wikiEnabled",
        "graphEnabled",
    ):
        if key in params and params[key] is not None:
            payload[key] = params[key]
    return {"base": svc.create_base(payload)}


def get_base(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    base = svc.get_base(kb_id)
    if base is None:
        raise StorageError("KB_NOT_FOUND", f"知识库不存在：{kb_id}")
    return {"base": base}


def update_base(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    payload = {k: v for k, v in params.items() if k not in {"kbId", "id"}}
    return {"base": svc.update_base(kb_id, payload)}


def delete_base(params: dict[str, Any]) -> dict[str, Any]:
    svc.delete_base(_require(params, "kbId"))
    return {"deleted": True}


def reindex_base(params: dict[str, Any]) -> dict[str, Any]:
    return svc.reindex_base(
        _require(params, "kbId"),
        embedding_model_ref=params.get("embeddingModelRef"),
        force=_bool(params, "force"),
    )


def reindex_all_bases(_params: dict[str, Any]) -> dict[str, Any]:
    return svc.reindex_all_bases(force=True)


def retry_document(params: dict[str, Any]) -> dict[str, Any]:
    return svc.retry_document_parse(
        _require(params, "kbId"), _require(params, "docId")
    )


# ── 文档 ─────────────────────────────────────────────────────────────────


def list_documents(params: dict[str, Any]) -> dict[str, Any]:
    return {"docs": svc.list_documents(_require(params, "kbId"))}


def get_document(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = _opt(params, "docId")
    kb_id = _opt(params, "kbId")
    doc = svc.resolve_document(kb_id, doc_id) if kb_id else svc.get_document(doc_id)
    if doc is None:
        raise StorageError("DOC_NOT_FOUND", f"文档不存在：{doc_id}")
    return {"doc": doc}


def get_document_content(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = _require(params, "docId")
    content = svc.get_document_content(doc_id, max_chars=_int(params, "maxChars", 500_000))
    if content is None:
        raise StorageError("DOC_NOT_FOUND", f"文档不存在：{doc_id}")
    return {"content": content}


def update_document_content(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "doc": svc.replace_document_content(
            _require(params, "docId"),
            _opt(params, "content"),
            title=params.get("title"),
        )
    }


def upload_manual_markdown(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "doc": svc.upload_manual_markdown(
            _require(params, "kbId"),
            title=_opt(params, "title") or "未命名",
            content=_opt(params, "content"),
            folder_path=_opt(params, "folderPath"),
        )
    }


def list_chunks(params: dict[str, Any]) -> dict[str, Any]:
    return {"chunks": svc.list_chunks(_require(params, "docId"))}


def delete_document(params: dict[str, Any]) -> dict[str, Any]:
    svc.delete_document(_require(params, "docId"))
    return {"deleted": True}


def resolve_document_file(params: dict[str, Any]) -> dict[str, Any]:
    info = svc.resolve_document_file(_require(params, "docId"))
    if info is None:
        raise StorageError("DOC_NOT_FOUND", "文档或原始文件不存在")
    return {"file": info}


def read_asset(params: dict[str, Any]) -> dict[str, Any]:
    """Return one extracted asset as base64 (small images only).

    The gateway is HTTP/JSON between sidecar and Node; base64 is the least
    invasive way to carry bytes without adding a second binary protocol.
    MAX_ASSET_BYTES (10MB) already bounds what can be stored.
    """
    asset_id = _require(params, "assetId")
    asset = get_asset(asset_id)
    if asset is None:
        raise StorageError("ASSET_NOT_FOUND", f"资产不存在：{asset_id}")
    try:
        path = resolve_blob(str(asset["blobPath"]), kb_id=str(asset["kbId"]))
    except ValueError:
        raise StorageError("ASSET_NOT_FOUND", f"资产路径非法：{asset_id}") from None
    if not path.is_file():
        raise StorageError("ASSET_NOT_FOUND", f"资产文件不存在：{asset_id}")
    data = path.read_bytes()
    media_type = mimetypes.guess_type(str(asset["blobPath"]))[0] or "application/octet-stream"
    return {
        "asset": {
            **asset,
            "mediaType": media_type,
            "byteSize": len(data),
            "base64": base64.b64encode(data).decode("ascii"),
        }
    }


# ── 文件夹 ───────────────────────────────────────────────────────────────


def list_folders(params: dict[str, Any]) -> dict[str, Any]:
    return {"folders": svc.list_folders(_require(params, "kbId"))}


def create_folder(params: dict[str, Any]) -> dict[str, Any]:
    return {"folder": svc.create_folder(_require(params, "kbId"), _safe_path(params, "path"))}


def rename_folder(params: dict[str, Any]) -> dict[str, Any]:
    # rename_folder(kb_id, from_path, to_path) —— to_path 是完整新路径，
    # 不是「新名字」。前端传的是什么就转什么，不要在这里拼路径。
    return {
        "folder": svc.rename_folder(
            _require(params, "kbId"),
            _safe_path(params, "path"),
            _safe_path(params, "newPath"),
        )
    }


def move_folder(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "folder": svc.move_folder(
            _require(params, "kbId"),
            _safe_path(params, "fromPath"),
            _safe_path(params, "parentPath"),
        )
    }


def delete_folder(params: dict[str, Any]) -> dict[str, Any]:
    # 移植实现的 mode 只有两种语义（不是 recursive）：
    #   move_up     —— 删文件夹元数据，文档上移到父目录（默认，最安全）
    #   delete_docs —— 连同文档一起软删
    mode = _opt(params, "mode", "move_up") or "move_up"
    if mode not in ("move_up", "delete_docs"):
        raise StorageError(
            "INVALID_MODE", "mode 必须是 move_up 或 delete_docs"
        )
    return {
        "deleted": svc.delete_folder(
            _require(params, "kbId"),
            _safe_path(params, "path"),
            mode=mode,
        )
    }


def move_document(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "doc": svc.move_document(
            _require(params, "docId"), _safe_path(params, "folderPath")
        )
    }


# ── 同步 / 导入 ──────────────────────────────────────────────────────────


def preview_local_folder_sync(params: dict[str, Any]) -> dict[str, Any]:
    return svc.preview_local_folder_sync(
        _require(params, "kbId"), params.get("root")
    )


def preview_resync_base(params: dict[str, Any]) -> dict[str, Any]:
    return svc.preview_resync_base(_require(params, "kbId"))


def import_local_folder(params: dict[str, Any]) -> dict[str, Any]:
    return svc.import_local_folder(
        _require(params, "kbId"),
        _require(params, "sourcePath"),
        upsert=_bool(params, "upsert", True),
        prune_missing=_bool(params, "pruneMissing"),
        folder_prefix=_opt(params, "folderPrefix"),
    )


def resync_base(params: dict[str, Any]) -> dict[str, Any]:
    return svc.resync_base(
        _require(params, "kbId"), prune_missing=_bool(params, "pruneMissing")
    )


# ── 检索 / 问答 ──────────────────────────────────────────────────────────


async def search(params: dict[str, Any]) -> dict[str, Any]:
    return await svc.search(
        _opt(params, "kbId"),
        _require(params, "query"),
        mode=_opt(params, "mode", "hybrid") or "hybrid",
        top_k=_int(params, "topK", 8),
        tags=params.get("tags") if isinstance(params.get("tags"), list) else None,
    )


async def search_all(params: dict[str, Any]) -> dict[str, Any]:
    return await svc.search_all(
        _require(params, "query"),
        mode=_opt(params, "mode", "hybrid") or "hybrid",
        top_k=_int(params, "topK", 8),
        tags=params.get("tags") if isinstance(params.get("tags"), list) else None,
        kb_ids=params.get("kbIds") if isinstance(params.get("kbIds"), list) else None,
    )


async def ask(params: dict[str, Any]) -> dict[str, Any]:
    return await svc.ask(
        _require(params, "kbId"),
        _require(params, "query"),
        doc_id=params.get("docId"),
        # 不传 topK 时交给 service 读该库的 retrieval_k（默认 6）；
        # 以前这里硬传 6，库设置里的条数永远不生效。
        top_k=_int(params, "topK", 0) or None,
        model_name=params.get("modelName"),
    )


# ── 统计 / 任务 / 活动 ───────────────────────────────────────────────────


def get_status(params: dict[str, Any]) -> dict[str, Any]:
    """库状态：文档数 + 健康度 + 向量统计 + 作业概况。

    EvoFlow 的 owned/service.py 没有独立的 `get_status`（那是 dataset 版 service 的
    函数），它把这几项分摊在 `list_bases` / `_vector_stats` / `job_stats` 里。
    这里负责把它们拼成一个前端一次就能拿全的响应。

    [坑] `_vector_stats` 返回的键是 `totalChunks` / `embeddedChunks`，
    不是 `chunks` / `embeddings`。早期按后者取值，导致「文档明明索引成功，
    统计里 chunks 永远是 0」，前端会误判成索引失败。
    """
    kb_id = _require(params, "kbId")
    base = svc.get_base(kb_id)
    if base is None:
        raise StorageError("KB_NOT_FOUND", f"知识库不存在：{kb_id}")

    # list_bases 会补 documentCount / documentHealth（跨库统计它已经算好了）
    enriched = next(
        (b for b in svc.list_bases() if str(b.get("id")) == kb_id),
        base,
    )
    documents = svc.list_documents(kb_id)
    vector = svc._vector_stats(  # noqa: SLF001 — 无公开替代，仅读取统计
        kb_id,
        model=str(base.get("embeddingModel") or ""),
        dim=base.get("embeddingDim"),
    )
    total_chunks = int(vector.get("totalChunks") or 0)
    embedded = int(vector.get("embeddedChunks") or 0)
    return {
        "kbId": kb_id,
        "documents": enriched.get("documentCount", len(documents)),
        "documentHealth": enriched.get("documentHealth", {}),
        "chunks": total_chunks,
        "embeddings": embedded,
        "vectorDim": base.get("embeddingDim"),
        "vectorReady": bool(vector.get("vectorized")),
        "vectorStatus": vector.get("status", "missing"),
        "jobs": svc.job_stats(kb_id),
    }


def job_stats(params: dict[str, Any]) -> dict[str, Any]:
    return svc.job_stats(_require(params, "kbId"))


def get_job(params: dict[str, Any]) -> dict[str, Any]:
    job = svc.get_job(_require(params, "jobId"))
    if job is None:
        raise StorageError("JOB_NOT_FOUND", "作业不存在")
    return {"job": job}


def list_jobs(params: dict[str, Any]) -> dict[str, Any]:
    states = params.get("states")
    return {
        "jobs": svc.list_jobs(
            _require(params, "kbId"),
            limit=_int(params, "limit", 50),
            states=[str(s) for s in states] if isinstance(states, list) else None,
        )
    }


def list_activities(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "activities": svc.list_activities(
            kb_id=_require(params, "kbId"),
            limit=_int(params, "limit", 50),
            before=params.get("before"),
        )
    }


def list_tags(params: dict[str, Any]) -> dict[str, Any]:
    return {"tags": svc.list_tags(_require(params, "kbId"))}


def set_document_tags(params: dict[str, Any]) -> dict[str, Any]:
    raw_tags = params.get("tags")
    if not isinstance(raw_tags, list):
        raise StorageError("MISSING_PARAM", "tags 必须是数组")
    doc = svc.set_document_tags(
        _require(params, "docId"),
        [str(tag) for tag in raw_tags if str(tag or "").strip()],
    )
    if doc is None:
        raise StorageError("DOC_NOT_FOUND", "文档不存在")
    return {"doc": doc}


def get_document_links(params: dict[str, Any]) -> dict[str, Any]:
    links = svc.get_document_links(_require(params, "docId"))
    if links is None:
        raise StorageError("DOC_NOT_FOUND", "文档不存在")
    return {"links": links}


def doc_graph(params: dict[str, Any]) -> dict[str, Any]:
    return svc.doc_graph(
        _require(params, "kbId"),
        center_doc_id=params.get("centerDocId"),
        depth=_int(params, "depth", 1),
    )


def enqueue_document_summary(params: dict[str, Any]) -> dict[str, Any]:
    return svc.enqueue_document_summary(
        _require(params, "docId"), force=_bool(params, "force")
    )


# ── 上传（走文件路径，不走 base64）────────────────────────────────────────


def upload_file(params: dict[str, Any]) -> dict[str, Any]:
    """上传：Node 侧把文件落到 incoming/ 后传路径进来，这里读字节再交给 service。

    为什么不走 base64：大文件（几百 MB 的 PDF）base64 后体积膨胀 33%，
    而且要让整份内容穿过 stdin 管道，会把 NDJSON 通道堵住。
    """
    from pathlib import Path

    path = Path(_require(params, "filePath"))
    if not path.is_file():
        raise StorageError("FILE_NOT_FOUND", f"文件不存在：{path}")
    rel_path = _opt(params, "relPath") or path.name
    return svc.upload_bytes(
        _require(params, "kbId"),
        file_name=Path(rel_path).name,
        data=path.read_bytes(),
        folder_path=_opt(params, "folderPath"),
        title=_opt(params, "title"),
    )


# ── 设置 ─────────────────────────────────────────────────────────────────
#
# 知识库设置是**全局**的（不像库级开关写在 kb_bases 里）：
# - primary：默认用「自建库」还是「内置库」
# - defaultEmbeddingModel：新建库时预选的向量模型
# - chatModel：问答/摘要用的对话模型
# - summaryDefaultEnabled：新建库是否默认开启自动摘要
#
# 实现直接转调 EvoFlow 移植过来的 `owned/settings.py`，那边已经把这套
# 读写与默认值回退逻辑写好了（含 registry 解析）。


def list_models(_params: dict[str, Any]) -> dict[str, Any]:
    """列出可用于向量嵌入的模型。

    数据源是 `config_repositories.list_models()`（由 app_config 从
    ZCODE_KNOWLEDGE_* 构造）。只返回看起来能做嵌入的 —— 把 rerank 模型
    也列进「向量模型」下拉会让用户选错。
    """
    from knowledge_sidecar.evoflow.persistence.config_repositories import list_models as _list

    out: list[dict[str, Any]] = []
    rerank_out: list[dict[str, Any]] = []
    chat_out: list[dict[str, Any]] = []
    seen: set[str] = set()
    seen_rerank: set[str] = set()
    seen_chat: set[str] = set()
    rows = _list()
    rerank_count = 0
    # 来源判定（2026-12-04）：本地配置优先展示为 local，其次才是 server。
    # 早先只区分 server/env，用户自己配的模型被误报成「环境变量」，
    # 设置页据此回填「本地模型」表单时找不到条目，看起来像「保存没生效」。
    local_rows = [row for row in rows if str(row.get("source") or "") == "local"]
    source = (
        "local"
        if local_rows
        else ("server" if any(str(row.get("source") or "") == "server" for row in rows) else "env")
    )
    # 本地条目排在前面：默认模型的选择逻辑取「第一个可用项」，
    # 顺序即优先级，本地配置因此天然优先于服务端下发。
    rows = local_rows + [row for row in rows if str(row.get("source") or "") != "local"]
    for row in rows:
        name = str(row.get("name") or "").strip()
        model_id = str(row.get("model") or name).strip()
        if not name:
            continue
        haystack = f"{name} {model_id}".lower()
        kind = str(row.get("kind") or "").strip().lower()
        # 聊天模型：库设置的「解析摘要模型」下拉用它。Host 下发条目带显式 kind=chat；
        # 环境变量回退没有该标记，因此只有显式 kind 才归入，避免把 embedding 误判成 chat。
        if kind == "chat":
            if name in seen_chat:
                continue
            seen_chat.add(name)
            chat_out.append(
                {
                    "name": name,
                    "display_name": str(row.get("display_name") or name),
                    "model": model_id,
                    "supportsChat": True,
                    # OCR 下拉只列支持图片输入的模型；这里显式给布尔值，
                    # 让渲染层不用去猜、也不会把缺失当成"支持"。
                    "supportsImage": bool(row.get("supportsImage")),
                    "source": str(row.get("source") or source),
                }
            )
            continue
        # Host 下发条目带显式 kind；环境变量回退仍按名字启发式判断。
        is_rerank = kind == "rerank" or (not kind and "rerank" in haystack)
        if is_rerank:
            # 重排序模型单独成表：设置页的「默认重排序模型」下拉需要它，
            # 但不能混进 embedding 列表（会让用户在建库时选错）。
            rerank_count += 1
            if name in seen_rerank:
                continue
            seen_rerank.add(name)
            rerank_out.append(
                {
                    "name": name,
                    "display_name": str(row.get("display_name") or name),
                    "model": model_id,
                    # 来源标记（server/env/local）：设置页据此回填「本地模型」表单，
                    # 也便于用户分辨当前用的是服务端下发还是自己配的。
                    "source": str(row.get("source") or source),
                    # 本地条目自带端点：设置页回填表单需要它，缺了就只能显示空。
                    **(
                        {"baseUrl": str(row.get("base_url") or "")}
                        if str(row.get("source") or "") == "local"
                        else {}
                    ),
                }
            )
            continue
        if name in seen:
            continue
        if kind != "embedding" and not any(
            tok in haystack for tok in ("embed", "bge", "m3", "nomic", "gte-")
        ):
            continue
        seen.add(name)
        out.append(
            {
                "name": name,
                "display_name": str(row.get("display_name") or name),
                "model": model_id,
                "supportsChat": False,
                "source": str(row.get("source") or source),
                **(
                    {"baseUrl": str(row.get("base_url") or "")}
                    if str(row.get("source") or "") == "local"
                    else {}
                ),
                **({"dimension": int(row["embedding_dim"])} if row.get("embedding_dim") else {}),
            }
        )
    return {
        "models": out,
        "rerankModels": rerank_out,
        "chatModels": chat_out,
        "embeddingCount": len(out),
        "rerankCount": rerank_count,
        "chatCount": len(chat_out),
        "source": source,
    }


def set_models(params: dict[str, Any]) -> dict[str, Any]:
    """更新 Host 下发的运行时模型注册表；空列表清除并回退环境变量。"""
    from knowledge_sidecar.evoflow.config.app_config import set_runtime_models
    from knowledge_sidecar.models import (
        ModelServiceClient,
        ModelServiceConfig,
        set_runtime_model_client,
    )

    base_url = str(params.get("baseUrl") or "").strip()
    api_key = str(params.get("apiKey") or "").strip()

    def parse_entries(key: str, kind: str) -> list[dict[str, Any]]:
        raw = params.get(key)
        if raw is None:
            return []
        if not isinstance(raw, list):
            raise StorageError("INVALID_PARAMS", f"{key} 必须是数组")
        entries: list[dict[str, Any]] = []
        for item in raw:
            if not isinstance(item, dict):
                raise StorageError("INVALID_PARAMS", f"{key} 元素必须是对象")
            name = str(item.get("name") or item.get("model") or "").strip()
            model = str(item.get("model") or name).strip()
            if not name or not model:
                raise StorageError("INVALID_PARAMS", f"{key} 缺少 name/model")
            # 条目可自带端点与密钥（本地模型）；缺省回落到整份配置的全局值。
            entry: dict[str, Any] = {
                "name": name,
                "model": model,
                "display_name": str(item.get("displayName") or item.get("display_name") or name),
                "kind": kind,
                "base_url": str(item.get("baseUrl") or item.get("base_url") or "").strip()
                or base_url,
                "api_key": str(item.get("apiKey") or item.get("api_key") or "").strip() or api_key,
                "source": str(item.get("source") or "").strip() or "server",
            }
            if kind == "chat" and item.get("supportsImage") is True:
                # 只做单向置真：没带或为假都按"不支持图片"处理。
                entry["supportsImage"] = True
            if kind == "embedding" and item.get("dimension") is not None:
                try:
                    entry["dimension"] = int(item["dimension"])
                except (TypeError, ValueError) as exc:
                    raise StorageError("INVALID_PARAMS", "embedding dimension 必须是整数") from exc
            entries.append(entry)
        return entries

    embedding_models = parse_entries("embeddingModels", "embedding")
    rerank_models = parse_entries("rerankModels", "rerank")
    # 聊天模型（问答/摘要）：只进 registry 供库设置选择，不参与 embedding/rerank
    # 的 ModelServiceClient 构造。
    chat_models = parse_entries("chatModels", "chat")
    if (embedding_models or rerank_models or chat_models) and not base_url:
        # 条目自带端点的本地模型不需要全局 baseUrl。
        has_own_endpoint = all(e["base_url"] for e in embedding_models + rerank_models)
        if not has_own_endpoint:
            raise StorageError("INVALID_PARAMS", "baseUrl 不能为空")

    # 顺序即优先级：调用方按「本地在前、服务端在后」下发，registry 保持原序。
    set_runtime_models([*embedding_models, *rerank_models, *chat_models])

    # 运行时 client 按能力分别取端点与密钥（2026-12-04）：向量和重排序可能是
    # 两家不同的服务商。早先两者共用一组 base_url/api_key，同时配本地模型时
    # 后写的一方会覆盖另一方，表现为「配了两个，只有一个生效」。
    primary_embedding = embedding_models[0] if embedding_models else None
    primary_rerank = rerank_models[0] if rerank_models else None
    if primary_embedding or primary_rerank:
        primary = primary_embedding or primary_rerank or {}
        set_runtime_model_client(
            ModelServiceClient(
                ModelServiceConfig(
                    base_url=str(primary.get("base_url") or base_url),
                    api_key=str(primary.get("api_key") or api_key),
                    embedding_model=primary_embedding["model"] if primary_embedding else "",
                    rerank_model=primary_rerank["model"] if primary_rerank else "",
                    embedding_base_url=str((primary_embedding or {}).get("base_url") or ""),
                    embedding_api_key=str((primary_embedding or {}).get("api_key") or ""),
                    rerank_base_url=str((primary_rerank or {}).get("base_url") or ""),
                    rerank_api_key=str((primary_rerank or {}).get("api_key") or ""),
                    # 修复原因（2026-12-04）：原先写死 auto，环境变量
                    # ZCODE_KNOWLEDGE_RERANK_FORMAT 在 Host 下发模型的路径上被忽略。
                    # 某些服务商的 rerank 响应既不是 {results:[]} 也不是顶层数组，
                    # auto 探测失败会静默降级到词面启发式——用户完全不知道重排序没生效。
                    # 这里改为优先读环境变量，未设置时才回落到 auto。
                    rerank_format=os.environ.get("ZCODE_KNOWLEDGE_RERANK_FORMAT", "").strip()
                    or "auto",
                )
            )
        )
    else:
        set_runtime_model_client(None)

    return list_models({})


def set_local_chat_models(params: dict[str, Any]) -> dict[str, Any]:
    """登记本地供应商（非企业服务端）的聊天模型。

    renderer 从自己的 provider 配置里读出可用聊天模型，带 baseUrl/apiKey 一并送来。
    这些模型与企业服务端下发的目录分开存放，`kb.models` 合并展示，
    让库设置的「解析摘要模型」也能选本地供应商的模型。
    """
    from knowledge_sidecar.evoflow.config.app_config import set_local_chat_models as _set

    raw = params.get("models")
    if raw is None:
        raw = []
    if not isinstance(raw, list):
        raise StorageError("INVALID_PARAMS", "models 必须是数组")
    entries: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise StorageError("INVALID_PARAMS", "models 元素必须是对象")
        name = str(item.get("name") or item.get("model") or "").strip()
        model = str(item.get("model") or name).strip()
        if not name or not model:
            raise StorageError("INVALID_PARAMS", "models 缺少 name/model")
        entries.append(
            {
                "name": name,
                "model": model,
                "display_name": str(item.get("displayName") or item.get("display_name") or name),
                "base_url": str(item.get("baseUrl") or item.get("base_url") or "").strip(),
                "api_key": str(item.get("apiKey") or item.get("api_key") or "").strip(),
                "provider_id": str(item.get("providerId") or item.get("provider_id") or "").strip(),
                # 视觉能力必须跟着这条本地通道一起过来：OCR 下拉只认这个标记，
                # 丢了它，本地供应商里的视觉模型会被整批筛掉，看起来像「模型不全」。
                "supportsImage": item.get("supportsImage") is True,
            }
        )
    _set(entries)
    return list_models({})


def probe_model(params: dict[str, Any]) -> dict[str, Any]:
    """测试一个向量/重排序模型端点是否可用（设置页「测试连接」按钮）。

    接受**表单里的当前值**而不是读注册表：用户需要在保存之前就知道端点、
    密钥和维度对不对，否则只能先存一遍再看检索是否正常，反馈太晚。

    只发最小的真实请求：向量模型用单条短文本，重排序模型用一条查询 + 两条文档。
    不做重试也不做降级——这里是诊断入口，失败必须把原因原样告诉用户。

    返回 `{ok, latencyMs, detail?, dimension?, model?}`，失败时 `detail` 带可读原因。
    """
    import time

    from knowledge_sidecar.models import (
        ModelServiceClient,
        ModelServiceConfig,
        ModelServiceError,
    )

    kind = str(params.get("kind") or "").strip().lower()
    model = str(params.get("model") or "").strip()
    base_url = str(params.get("baseUrl") or params.get("base_url") or "").strip()
    api_key = str(params.get("apiKey") or params.get("api_key") or "").strip()
    if kind not in {"embedding", "rerank"}:
        raise StorageError("INVALID_PARAMS", "kind 必须是 embedding 或 rerank")
    if not model:
        raise StorageError("INVALID_PARAMS", "缺少模型 ID")
    if not base_url:
        raise StorageError("INVALID_PARAMS", "缺少 Base URL")

    config = ModelServiceConfig(
        base_url=base_url,
        api_key=api_key,
        embedding_model=model if kind == "embedding" else "",
        rerank_model=model if kind == "rerank" else "",
        rerank_format=os.environ.get("ZCODE_KNOWLEDGE_RERANK_FORMAT", "").strip() or "auto",
        # 探测要快：卡住的端点不能把设置页拖住一分钟。
        timeout=20.0,
    )
    client = ModelServiceClient(config)
    started = time.monotonic()
    try:
        if kind == "embedding":
            vectors = client.embed(["连接测试"])
            latency = int((time.monotonic() - started) * 1000)
            dimension = len(vectors[0]) if vectors and vectors[0] else 0
            # 维度对不上是检索失效的最常见原因，这里主动比对用户填的值。
            expected = params.get("dimension")
            warning = ""
            if expected is not None:
                try:
                    expected_int = int(expected)
                except (TypeError, ValueError):
                    expected_int = 0
                if expected_int > 0 and dimension and dimension != expected_int:
                    warning = f"实际维度 {dimension}，与填写的 {expected_int} 不一致"
            return {
                "ok": True,
                "latencyMs": latency,
                "dimension": dimension,
                "warning": warning,
            }
        pairs = client.rerank("测试查询", ["第一段文本", "第二段文本"], top_n=2)
        latency = int((time.monotonic() - started) * 1000)
        return {"ok": True, "latencyMs": latency, "resultCount": len(pairs)}
    except ModelServiceError as exc:
        return {
            "ok": False,
            "latencyMs": int((time.monotonic() - started) * 1000),
            "detail": f"{exc.code}: {exc.message}",
        }
    except Exception as exc:  # noqa: BLE001 — 诊断入口要把任何异常都报给用户
        return {
            "ok": False,
            "latencyMs": int((time.monotonic() - started) * 1000),
            "detail": str(exc) or exc.__class__.__name__,
        }


def get_settings(_params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned import settings as kb_settings

    return kb_settings.settings_payload()


def _set_settings(params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned import settings as kb_settings

    # 逐项可选更新：只处理请求里出现的键，避免「没传就清空」。
    if "primary" in params and params["primary"] is not None:
        kb_settings.set_primary(str(params["primary"]))
    if "defaultEmbeddingModel" in params:
        raw = params["defaultEmbeddingModel"]
        kb_settings.set_default_embedding_model(
            None if raw is None else str(raw)
        )
    if "defaultRerankModel" in params:
        raw = params["defaultRerankModel"]
        kb_settings.set_default_rerank_model(None if raw is None else str(raw))
    if "chatModel" in params:
        raw = params["chatModel"]
        kb_settings.set_chat_model(None if raw is None else str(raw))
    if "modelSpec" in params:
        # {name, model?, baseUrl, apiKey}；传 null 清空，回退到 registry 推断。
        raw = params["modelSpec"]
        kb_settings.set_model_spec(raw if isinstance(raw, dict) else None)
    if "summaryDefaultEnabled" in params and params["summaryDefaultEnabled"] is not None:
        kb_settings.set_default_summary_enabled(bool(params["summaryDefaultEnabled"]))
    if "agentKbIds" in params and isinstance(params["agentKbIds"], list):
        kb_settings.set_agent_kb_ids([str(kid) for kid in params["agentKbIds"]])

    # 全局默认（2026-12-13）：检索参数落到所有现存库；能力开关只作为新建库默认。
    applied = 0
    if "defaultRetrievalK" in params or "defaultContextCharBudget" in params:
        try:
            k = kb_settings.set_default_retrieval_k(
                int(params.get("defaultRetrievalK") or kb_settings.get_default_retrieval_k())
            )
            budget = kb_settings.set_default_context_budget(
                int(
                    params.get("defaultContextCharBudget")
                    or kb_settings.get_default_context_budget()
                )
            )
            applied = svc.apply_retrieval_defaults_to_all(
                retrieval_k=k, context_char_budget=budget
            )
        except (TypeError, ValueError):
            logger.debug("invalid retrieval defaults ignored", exc_info=True)
    if "defaultVectorEnabled" in params and params["defaultVectorEnabled"] is not None:
        kb_settings.set_default_vector_enabled(bool(params["defaultVectorEnabled"]))
    if "defaultGraphEnabled" in params and params["defaultGraphEnabled"] is not None:
        kb_settings.set_default_graph_enabled(bool(params["defaultGraphEnabled"]))
    if "defaultWikiEnabled" in params and params["defaultWikiEnabled"] is not None:
        kb_settings.set_default_wiki_enabled(bool(params["defaultWikiEnabled"]))
    if "ocrEnabled" in params and params["ocrEnabled"] is not None:
        kb_settings.set_ocr_enabled(bool(params["ocrEnabled"]))
    if "ocrModel" in params:
        kb_settings.set_ocr_model(str(params.get("ocrModel") or ""))
    if "defaultChunkSize" in params or "defaultChunkOverlap" in params:
        try:
            # 语义：键缺失 = 保持当前值；显式传 null/空串 = 复位成「跟随模型推荐」（存 0）。
            # 这里不能用 `or` 兜底：`0` 是合法值（重叠 0），会被当成假值吞掉。
            if "defaultChunkSize" in params:
                raw_size = params.get("defaultChunkSize")
                size = 0 if raw_size in (None, "") else int(raw_size)
            else:
                size = kb_settings.get_default_chunk_size()
            size = kb_settings.set_default_chunk_size(size)
            if "defaultChunkOverlap" in params:
                raw_overlap = params.get("defaultChunkOverlap")
                overlap = 0 if raw_overlap in (None, "") else int(raw_overlap)
            else:
                overlap = kb_settings.get_default_chunk_overlap()
            overlap = kb_settings.set_default_chunk_overlap(overlap)
            # size=0 表示不覆盖：不要拿 0 去写各库（0 会把分块切坏）。
            if size and overlap >= size:
                overlap = max(size - 1, 0)
                kb_settings.set_default_chunk_overlap(overlap)
            applied = (
                svc.apply_chunk_defaults_to_all(
                    chunk_size=size, chunk_overlap=overlap
                )
                if size
                else 0
            )
        except (TypeError, ValueError):
            logger.debug("invalid chunk defaults ignored", exc_info=True)

    payload = kb_settings.settings_payload()
    payload["appliedToBases"] = applied
    return payload


# ── Wiki ─────────────────────────────────────────────────────────────────


def list_wiki_pages(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "pages": wiki_store.list_pages(
            _require(params, "kbId"), page_type=params.get("pageType")
        )
    }


def get_wiki_page(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    slug = _opt(params, "slug")
    page = wiki_store.get_page(kb_id, slug) if slug else wiki_store.get_page_by_id(
        _require(params, "pageId")
    )
    if page is None:
        raise StorageError("PAGE_NOT_FOUND", "Wiki 页面不存在")
    return {"page": page}


def update_wiki_page(params: dict[str, Any]) -> dict[str, Any]:
    # upsert_page 的参数全是 keyword-only，位置传参会 TypeError。
    return {
        "page": wiki_store.upsert_page(
            kb_id=_require(params, "kbId"),
            slug=_require(params, "slug"),
            title=_opt(params, "title") or _opt(params, "slug"),
            body_md=_opt(params, "bodyMd"),
            page_type=_opt(params, "pageType", "manual") or "manual",
            edit_source="manual",
            editor_id=_opt(params, "editorId", "local") or "local",
        )
    }


def list_wiki_revisions(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    slug = _require(params, "slug")
    limit = int(params.get("limit") or 50)
    return {"revisions": wiki_store.list_revisions(kb_id, slug, limit=limit)}


def get_wiki_revision(params: dict[str, Any]) -> dict[str, Any]:
    kb_id = _require(params, "kbId")
    slug = _require(params, "slug")
    version = int(params.get("version") or 0)
    revision = wiki_store.get_revision(kb_id, slug, version)
    if revision is None:
        raise StorageError("REVISION_NOT_FOUND", "该历史版本不存在")
    return {"revision": revision}


def revert_wiki_page(params: dict[str, Any]) -> dict[str, Any]:
    """把页面回滚到指定版本（当前内容先入历史，回滚本身再生成一个新版本）。"""
    return {
        "page": wiki_store.revert_to_version(
            _require(params, "kbId"),
            _require(params, "slug"),
            int(params.get("version") or 0),
            editor_id=_opt(params, "editorId", "local") or "local",
        )
    }


def merge_wiki_concepts(params: dict[str, Any]) -> dict[str, Any]:
    """把若干概念页手工合并进目标页（同义不同名时用）。"""
    return wiki_store.merge_concept_pages(
        _require(params, "kbId"),
        _require(params, "slug"),
        [str(x) for x in (params.get("sourceSlugs") or [])],
    )


def get_wiki_graph(params: dict[str, Any]) -> dict[str, Any]:
    return wiki_store.graph_payload(_require(params, "kbId"))


def list_wiki_folders(params: dict[str, Any]) -> dict[str, Any]:
    return {"folders": wiki_store.list_folders(_require(params, "kbId"))}


def rebuild_wiki(params: dict[str, Any]) -> dict[str, Any]:
    """生成/重建 Wiki。

    修复（2026-12-06）：此前 UI 走 `/reindex`，而 reindex 只重排向量；
    wiki_ingest 只有在 `wiki_enabled=1` 时才会被索引流程顺带排队，首次生成
    永远不触发，表现为「点生成 Wiki 从无反应」。这里直接入队 wiki_ingest。
    """
    kb_id = _require(params, "kbId")
    svc.ensure_owned_kb_worker_started()
    from .wiki_pipeline import enqueue_wiki_rebuild

    return {"job": enqueue_wiki_rebuild(kb_id)}


# ── 知识图谱（KG）────────────────────────────────────────────────────────


def list_kg_nodes(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "nodes": kg_store.list_nodes(
            _require(params, "kbId"), limit=_int(params, "limit", 200)
        )
    }


def get_kg_graph(params: dict[str, Any]) -> dict[str, Any]:
    return kg_store.graph_payload(
        _require(params, "kbId"),
        center=params.get("center"),
        limit=_int(params, "limit", 80),
    )


def get_kg_stats(params: dict[str, Any]) -> dict[str, Any]:
    return kg_store.stats(_require(params, "kbId"))


# ── GraphRAG 只读接口（2026-12-13）────────────────────────────────────────
# 与上面的 kg_*（G2 三元组，只画图不参与检索）是两套东西：这套按实体 key
# 合并、每条关系留证据 chunk，供检索与实体详情使用。


def graph_view_rpc(params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned import graph_store
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    kb_id = _require(params, "kbId")
    with db_for_kb(kb_id) as conn:
        graph_store.ensure_graph_schema(conn)
        graph = graph_store.graph_view(
            conn,
            kb_id,
            query=str(params.get("q") or ""),
            limit=_int(params, "limit", 200),
        )
        stats = graph_store.graph_stats(conn, kb_id)

    # 存量库兜底（2026-12-13）：图里一个实体都没有、但分块已经建过索引时，
    # 说明这个库建得比图抽取逻辑更早，自动排一次整库抽取，别让用户对着空画布发呆。
    backfill = None
    if not (stats or {}).get("entities"):
        from knowledge_sidecar.owned.graph_extract import ensure_backfill

        try:
            backfill = ensure_backfill(kb_id)
        except Exception:  # 补建失败不能影响看图
            backfill = None
    return {"graph": graph, "stats": stats, "backfill": backfill}


def graph_stats_rpc(params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned import graph_store
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    kb_id = _require(params, "kbId")
    with db_for_kb(kb_id) as conn:
        graph_store.ensure_graph_schema(conn)
        return graph_store.graph_stats(conn, kb_id)


def graph_entity_rpc(params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned import graph_store
    from knowledge_sidecar.owned.kb_conn import db_for_kb

    kb_id = _require(params, "kbId")
    key = _require(params, "key")
    with db_for_kb(kb_id) as conn:
        graph_store.ensure_graph_schema(conn)
        entity = graph_store.entity_view(conn, kb_id, key)
    if entity is None:
        raise StorageError("NOT_FOUND", "实体不存在")
    return entity


def graph_extract_rpc(params: dict[str, Any]) -> dict[str, Any]:
    from knowledge_sidecar.owned.graph_extract import enqueue_graph_extract

    kb_id = _require(params, "kbId")
    doc_id = _opt(params, "docId")
    # 按钮语义是「重建」：整库直接 force，单文档仍按未建过的分块增量跑。
    return {
        "job": enqueue_graph_extract(
            kb_id,
            doc_id=str(doc_id) if doc_id else None,
            force=not doc_id,
        ),
        "queued": True,
    }


def enqueue_kg_extract_rpc(params: dict[str, Any]) -> dict[str, Any]:
    """排队抽取实体关系（图谱 G2）。

    修复原因（2026-12-04）：`kg_pipeline.enqueue_kg_extract` 早已实现，
    但既没进 REGISTRY 也没有任何调用方——UI 上点「抽取实体」实际打的是
    `/reindex`（重建向量索引），实体图永远是空的，图谱增强检索也就永远
    不会生效。这里把真正的抽取入口暴露出来。
    """
    from knowledge_sidecar.owned.kg_pipeline import enqueue_kg_extract

    kb_id = _require(params, "kbId")
    doc_id = _opt(params, "docId")
    job = enqueue_kg_extract(
        kb_id,
        doc_id=str(doc_id) if doc_id else None,
        heuristic_only=_bool(params, "heuristicOnly"),
    )
    return {"job": job, "queued": True}


# ── 注册表：RPC 方法名 → 处理函数 ────────────────────────────────────────
#
# 方法名沿用 EvoFlow 前端的既有契约（`kb_bases.*` / `kb_docs.*` / `kb_wiki.*`），
# 这样前端 `kb-api.ts` 那 56 个方法不用改一行 —— 它们本来就是按这套名字写的。

REGISTRY: dict[str, Any] = {
    # 库
    "kb.list": list_bases,
    "kb.create": create_base,
    "kb.get": get_base,
    "kb.update": update_base,
    "kb.delete": delete_base,
    "kb.reindex": reindex_base,
    "kb.reindexAll": reindex_all_bases,
    "kb.retryDoc": retry_document,
    # 文档
    "kb.listDocs": list_documents,
    "kb.getDoc": get_document,
    "kb.readDoc": get_document_content,
    "kb.updateDocContent": update_document_content,
    "kb.listChunks": list_chunks,
    "kb.deleteDoc": delete_document,
    "kb.docFile": resolve_document_file,
    "kb.asset": read_asset,
    "kb.upload": upload_file,
    "kb.createManual": upload_manual_markdown,
    # 文件夹
    "kb.folder.list": list_folders,
    "kb.folder.create": create_folder,
    "kb.folder.rename": rename_folder,
    "kb.folder.move": move_folder,
    "kb.folder.delete": delete_folder,
    "kb.doc.move": move_document,
    # 同步
    "kb.sync.preview": preview_local_folder_sync,
    "kb.sync.previewResync": preview_resync_base,
    "kb.sync.import": import_local_folder,
    "kb.sync.resync": resync_base,
    # 模型与设置
    "kb.models": list_models,
    "kb.models.set": set_models,
    "kb.models.probe": probe_model,
    "kb.chatModels.set": set_local_chat_models,
    "kb.settings.get": get_settings,
    "kb.settings.set": _set_settings,
    # 检索
    "kb.search": search,
    "kb.searchAll": search_all,
    "kb.ask": ask,
    # 统计
    "kb.stats": get_status,
    "kb.jobStats": job_stats,
    "kb.job": get_job,
    "kb.listJobs": list_jobs,
    "kb.listActivities": list_activities,
    "kb.listTags": list_tags,
    "kb.setDocTags": set_document_tags,
    "kb.docLinks": get_document_links,
    "kb.docGraph": doc_graph,
    "kb.summary": enqueue_document_summary,
    # Wiki
    "kb.wiki.list": list_wiki_pages,
    "kb.wiki.get": get_wiki_page,
    "kb.wiki.update": update_wiki_page,
    "kb.wiki.revisions": list_wiki_revisions,
    "kb.wiki.revision": get_wiki_revision,
    "kb.wiki.revert": revert_wiki_page,
    "kb.wiki.merge": merge_wiki_concepts,
    "kb.wiki.graph": get_wiki_graph,
    "kb.wiki.folders": list_wiki_folders,
    "kb.wiki.rebuild": rebuild_wiki,
    # 图谱
    "kb.kg.nodes": list_kg_nodes,
    "kb.kg.graph": get_kg_graph,
    "kb.kg.stats": get_kg_stats,
    "kb.kg.extract": enqueue_kg_extract_rpc,
    "kb.graph.view": graph_view_rpc,
    "kb.graph.stats": graph_stats_rpc,
    "kb.graph.entity": graph_entity_rpc,
    "kb.graph.extract": graph_extract_rpc,
}

__all__ = ["REGISTRY"]
