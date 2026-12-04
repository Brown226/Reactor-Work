"""`evoflow.config.app_config` 的等价实现。

EvoFlow 用 config.yaml 承载「已配置的模型列表」和路径设置。本仓没有 YAML
配置体系，模型端点来自 `ZCODE_KNOWLEDGE_*` 环境变量（spec §4.4）。

这里构造**恰好够移植代码用的** AppConfig：
- `models`：把环境变量里的 embedding / rerank 模型包装成模型条目，
  这样 `embedding/registry.py` 的「按名字找 embedding 模型」逻辑能正常工作；
- `get_model_config(ident)`：按名字/id 查模型；
- `model_extra`：空的 paths 配置，让 `kb_root` 回落到 `paths.knowledge_root()`。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any

from .model_config import ModelConfig

# 模型条目直接复用 ModelConfig —— 移植代码（embedding/registry.py 等）会把
# `cfg.models` 里的元素当 ModelConfig 用，字段必须一致。
ModelEntry = ModelConfig


def _env(name: str) -> str:
    return (os.environ.get(name) or "").strip()


@dataclass
class AppConfig:
    """最小配置对象：只提供移植代码会读的字段。"""

    models: list[ModelConfig] = field(default_factory=list)
    model_extra: dict[str, Any] = field(default_factory=dict)

    def get_model_config(self, identifier: str) -> ModelConfig | None:
        """按 name / model / display_name 精确或大小写不敏感地查模型。"""
        ident = str(identifier or "").strip()
        if not ident:
            return None
        lowered = ident.lower()
        for entry in self.models:
            if ident in (entry.name, entry.model, entry.display_name):
                return entry
            if lowered in (entry.name.lower(), entry.model.lower(), entry.display_name.lower()):
                return entry
        return None


def _build_env_models() -> list[ModelConfig]:
    """从环境变量构造兼容模型列表。"""
    base_url = _env("ZCODE_KNOWLEDGE_MODEL_BASE_URL")
    api_key = _env("ZCODE_KNOWLEDGE_MODEL_API_KEY")
    models: list[ModelConfig] = []

    embedding_model = _env("ZCODE_KNOWLEDGE_EMBEDDING_MODEL")
    if base_url and embedding_model:
        models.append(
            ModelConfig(
                name=embedding_model,
                model=embedding_model,
                use="openai-compatible",
                vendor="openai-compatible",
                base_url=base_url,
                api_key=api_key,
                display_name=embedding_model,
                extra={"kind": "embedding"},
            )
        )

    rerank_model = _env("ZCODE_KNOWLEDGE_RERANK_MODEL")
    if base_url and rerank_model:
        models.append(
            ModelConfig(
                name=rerank_model,
                model=rerank_model,
                use="openai-compatible",
                vendor="openai-compatible",
                base_url=base_url,
                api_key=api_key,
                display_name=rerank_model,
                extra={"kind": "rerank"},
            )
        )

    return models


_runtime_models: list[ModelConfig] | None = None
# 本地供应商（非企业服务端）的聊天模型。单独一份，避免被 kb.models.set 的整体
# 覆盖清掉；_build_models 时与 Host 下发模型合并。
_local_chat_models: list[ModelConfig] | None = None
# 本地手工配置的知识库模型（向量 / 重排序）。与 chat 分开存：
# 这两类直接影响索引维度与检索质量，需要用户显式填写端点、密钥与维度，
# 不走 provider 体系自动推断（见 settings 页「本地模型」表单）。
_local_kb_models: list[ModelConfig] | None = None


def set_runtime_models(entries: list[dict[str, Any]]) -> None:
    """更新 Host 经本地 RPC 注入的模型；空列表清除覆盖并回退环境变量。"""
    global _runtime_models, _config
    runtime: list[ModelConfig] = []
    for raw in entries:
        if not isinstance(raw, dict):
            raise ValueError("runtime model entry must be an object")
        name = str(raw.get("name") or raw.get("model") or "").strip()
        model = str(raw.get("model") or name).strip()
        kind = str(raw.get("kind") or "").strip()
        if not name or not model:
            raise ValueError("runtime model name/model is required")
        # chat：知识库问答/摘要用的文本模型，只登记进 registry 供库设置选择。
        if kind not in {"embedding", "rerank", "chat"}:
            raise ValueError("runtime model kind must be embedding, rerank or chat")
        dimension = raw.get("dimension")
        if dimension is not None:
            try:
                dimension = int(dimension)
            except (TypeError, ValueError) as exc:
                raise ValueError("runtime embedding dimension must be an integer") from exc
            if dimension <= 0:
                raise ValueError("runtime embedding dimension must be positive")
        runtime.append(
            ModelConfig(
                name=name,
                model=model,
                use="openai-compatible",
                vendor="openai-compatible",
                base_url=str(raw.get("base_url") or "").strip() or None,
                api_key=str(raw.get("api_key") or "").strip() or None,
                display_name=str(raw.get("display_name") or name).strip() or name,
                embedding_dim=dimension if kind == "embedding" else None,
                extra={"kind": kind, "source": "server"},
            )
        )
    _runtime_models = runtime or None
    _config = None


def set_local_chat_models(entries: list[dict[str, Any]]) -> None:
    """更新本地供应商提供的聊天模型（问答/摘要）。

    与 `set_runtime_models` 分开存放：企业服务端目录每次同步都会整体覆盖，
    而本地供应商模型来自用户自己的 provider 配置，必须独立保留、合并展示。
    """
    global _local_chat_models, _config
    local: list[ModelConfig] = []
    for raw in entries:
        if not isinstance(raw, dict):
            raise ValueError("local chat model entry must be an object")
        name = str(raw.get("name") or raw.get("model") or "").strip()
        model = str(raw.get("model") or name).strip()
        if not name or not model:
            raise ValueError("local chat model name/model is required")
        local.append(
            ModelConfig(
                name=name,
                model=model,
                use="openai-compatible",
                vendor="openai-compatible",
                base_url=str(raw.get("base_url") or "").strip() or None,
                api_key=str(raw.get("api_key") or "").strip() or None,
                display_name=str(raw.get("display_name") or name).strip() or name,
                extra={
                    "kind": "chat",
                    "source": "local",
                    "provider_id": str(raw.get("provider_id") or "").strip(),
                },
            )
        )
    _local_chat_models = local or None
    _config = None


def set_local_kb_models(entries: list[dict[str, Any]]) -> None:
    """登记本地手工配置的知识库模型（向量 / 重排序）。

    与 `set_local_chat_models` 分开：聊天模型从 provider 体系自动读，
    而向量/重排序模型需要用户显式给出端点、密钥和（向量的）维度——
    维度决定索引空间，填错会让检索失效，不能靠推断。

    同样与 `_runtime_models`（企业服务端目录）分开存，服务端每次同步
    整体覆盖自己那份，不会把用户手配的本地模型冲掉。
    """
    global _local_kb_models, _config
    local: list[ModelConfig] = []
    for raw in entries:
        if not isinstance(raw, dict):
            raise ValueError("local kb model entry must be an object")
        name = str(raw.get("name") or raw.get("model") or "").strip()
        model = str(raw.get("model") or name).strip()
        kind = str(raw.get("kind") or "").strip().lower()
        if not name or not model:
            raise ValueError("local kb model name/model is required")
        if kind not in {"embedding", "rerank"}:
            raise ValueError("local kb model kind must be embedding or rerank")
        base_url = str(raw.get("base_url") or "").strip()
        api_key = str(raw.get("api_key") or "").strip()
        if not base_url or not api_key:
            raise ValueError("local kb model requires base_url and api_key")
        extra: dict[str, Any] = {"kind": kind, "source": "local"}
        dimension: int | None = None
        if kind == "embedding":
            raw_dim = raw.get("dimension")
            if raw_dim is not None:
                try:
                    dimension = int(raw_dim)
                except (TypeError, ValueError) as exc:
                    raise ValueError("embedding dimension must be an integer") from exc
                if dimension <= 0:
                    raise ValueError("embedding dimension must be positive")
        local.append(
            ModelConfig(
                name=name,
                model=model,
                use="openai-compatible",
                vendor="openai-compatible",
                base_url=base_url,
                api_key=api_key,
                display_name=str(raw.get("display_name") or name).strip() or name,
                # embedding_dim 是 ModelConfig 的独立字段（不是 extra），
                # 只有写在这里 `list_models` 才能把它读出来给前端下拉展示。
                embedding_dim=dimension,
                extra=extra,
            )
        )
    _local_kb_models = local or None
    _config = None


def _build_models() -> list[ModelConfig]:
    """Host 运行时模型优先，本地聊天模型与环境变量补充。

    同名模型以 Host 下发为准（企业服务端目录是权威）；本地聊天模型只在
    名字不冲突时补进来，避免覆盖服务端同名模型的凭据与端点。
    """
    merged = {entry.name: entry for entry in _runtime_models or []}
    for entry in _local_chat_models or []:
        merged.setdefault(entry.name, entry)
    # 本地手工配置的向量/重排序模型：同样只在名字不冲突时补进来。
    for entry in _local_kb_models or []:
        merged.setdefault(entry.name, entry)
    for entry in _build_env_models():
        merged.setdefault(entry.name, entry)
    return list(merged.values())


def has_local_kb_models() -> bool:
    """是否有本地手工配置的向量/重排序模型。

    服务端目录同步据此决定要不要重建 ModelServiceClient：
    本地配置是用户显式选择，优先于服务端下发。
    """
    return bool(_local_kb_models)


_config: AppConfig | None = None


def get_app_config() -> AppConfig:
    """返回配置单例。环境变量在首次调用时读取。"""
    global _config
    if _config is None:
        _config = AppConfig(models=_build_models())
    return _config


def reset_app_config_for_tests() -> None:
    """测试用：清掉单例，下次调用重新读环境变量。"""
    global _config
    _config = None


__all__ = [
    "AppConfig",
    "ModelConfig",
    "ModelEntry",
    "get_app_config",
    "reset_app_config_for_tests",
    "set_local_chat_models",
    "has_local_kb_models",
    "set_local_kb_models",
    "set_runtime_models",
]
