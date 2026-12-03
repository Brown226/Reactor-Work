"""Owned knowledge preference settings (primary + default embedding)."""

from __future__ import annotations

import json
from typing import Any, Literal

from knowledge_sidecar.evoflow.persistence import config_repositories as cfg_repo

PRIMARY_KEY = "knowledge.primary"
DEFAULT_EMBEDDING_KEY = "knowledge.owned.default_embedding_model"
# 全局默认重排序模型（registry name）。空表示不指定，沿用运行时目录里的第一个
# rerank 模型；显式指定后由混合检索在精排阶段优先使用它。
DEFAULT_RERANK_KEY = "knowledge.owned.default_rerank_model"
# Chat model used by owned-KB features (Ask AI + document summaries). Empty
# means "follow the global default chat model".
CHAT_MODEL_KEY = "knowledge.owned.chat_model"
# Agent 检索范围：为空表示全部库；非空时 knowledge 工具只能 list/search/read
# 这些库。存 JSON 数组（库 id），供 Gateway 与 CLI 工具共同读取。
AGENT_KB_IDS_KEY = "knowledge.owned.agent_kb_ids"
# Per-base kill switch for automatic document summaries. Off by default: an
# LLM summary is a billed side effect, so it must be opted into explicitly.
DEFAULT_SUMMARY_KEY = "knowledge.owned.summary_default_enabled"
PrimaryMode = Literal["owned", "vault", "auto"]


def get_primary() -> PrimaryMode:
    raw = cfg_repo.get_app_setting(PRIMARY_KEY)
    val = str(raw or "owned").strip().lower()
    if val in ("owned", "vault", "auto"):
        return val  # type: ignore[return-value]
    return "owned"


def set_primary(mode: str) -> PrimaryMode:
    val = str(mode or "owned").strip().lower()
    if val not in ("owned", "vault", "auto"):
        raise ValueError("primary must be owned|vault|auto")
    cfg_repo.set_app_setting(PRIMARY_KEY, val)
    return val  # type: ignore[return-value]


def get_default_embedding_model() -> str:
    raw = cfg_repo.get_app_setting(DEFAULT_EMBEDDING_KEY)
    return str(raw or "").strip()


def set_default_embedding_model(ref: str | None) -> str:
    """Store registry model ``name`` as the owned-KB default. Empty clears."""
    val = str(ref or "").strip()
    if val:
        from knowledge_sidecar.owned.embedding_bind import resolve_model_config

        if resolve_model_config(val) is None:
            raise ValueError(f"embedding model not found in registry: {val}")
    cfg_repo.set_app_setting(DEFAULT_EMBEDDING_KEY, val)
    return val


def get_default_rerank_model() -> str:
    raw = cfg_repo.get_app_setting(DEFAULT_RERANK_KEY)
    return str(raw or "").strip()


def set_default_rerank_model(ref: str | None) -> str:
    """Store registry rerank model ``name`` as the owned-KB default. Empty clears.

    校验方式与 embedding 一致：只有 registry 里真实存在的 rerank 模型才能被保存，
    避免用户在界面上选到已下线的模型后，检索时才在重排阶段静默降级。
    """
    val = str(ref or "").strip()
    if val:
        from knowledge_sidecar.evoflow.persistence import config_repositories as _cfg

        rows = _cfg.list_models()
        hit = next(
            (
                row
                for row in rows
                if str(row.get("name") or "").strip() == val
                and (
                    str(row.get("kind") or "").strip().lower() == "rerank"
                    or "rerank" in f"{row.get('name') or ''} {row.get('model') or ''}".lower()
                )
            ),
            None,
        )
        if hit is None:
            raise ValueError(f"rerank model not found in registry: {val}")
    cfg_repo.set_app_setting(DEFAULT_RERANK_KEY, val)
    return val


def _resolve_registry_chat_model(ref: str) -> str:
    """Validate a registry chat model name; return "" while models are unloaded.

    Lets ``knowledge.owned.chat_model`` be written before the model registry is
    built (e.g. first-run seeding) without silently dropping the setting.
    """
    val = str(ref or "").strip()
    if not val:
        return ""
    try:
        from knowledge_sidecar.evoflow.config.app_config import get_app_config

        cfg = get_app_config()
        if not getattr(cfg, "models", None):
            return val
        # Host 下发的 chat 模型在 registry 里 kind=chat；get_model_config 只按
        # embedding/rerank 建索引，所以这里显式按 kind 再查一遍。
        chat_names = {
            str(row.get("name") or "").strip()
            for row in getattr(cfg, "models", None) or []
            if isinstance(row, dict) and str(row.get("kind") or "").lower() == "chat"
        }
        if val in chat_names:
            return val
        if cfg.get_model_config(val) is None:
            raise ValueError(f"chat model not found in registry: {val}")
    except ValueError:
        raise
    except Exception:
        return val
    return val


def get_chat_model() -> str:
    """Configured knowledge chat model, or "" to follow the global default."""
    raw = cfg_repo.get_app_setting(CHAT_MODEL_KEY)
    return str(raw or "").strip()


def set_chat_model(ref: str | None) -> str:
    val = _resolve_registry_chat_model(ref or "")
    cfg_repo.set_app_setting(CHAT_MODEL_KEY, val)
    return val


def resolve_chat_model_name() -> str:
    """Registry name of the chat model KB features will actually use ("" if none).

    Single source of truth for Ask AI + summary jobs, so the settings panel can
    show exactly what runs instead of a UI-local dropdown default.

    优先级：显式保存的模型 → registry 里第一个 chat 模型（Host 下发的服务端模型）。
    后者让界面默认显示「跟随全局默认（xxx）」，不再一律显示「未配置」。
    """
    configured = get_chat_model()
    if configured:
        try:
            from knowledge_sidecar.evoflow.config.app_config import get_app_config

            if get_app_config().get_model_config(configured) is not None:
                return configured
        except Exception:
            return configured
    try:
        from knowledge_sidecar.evoflow.config.app_config import get_app_config

        cfg = get_app_config()
        for row in getattr(cfg, "models", None) or []:
            kind = str(row.get("kind") or "").strip().lower() if isinstance(row, dict) else ""
            if kind == "chat":
                return str(row.get("name") or "").strip()
        from knowledge_sidecar.evoflow.models.factory import _default_resolved_model_name

        return _default_resolved_model_name(cfg)
    except Exception:
        return ""


def get_default_summary_enabled() -> bool:
    """Whether newly created KBs start with automatic summaries on (default: off)."""
    raw = cfg_repo.get_app_setting(DEFAULT_SUMMARY_KEY)
    if raw is None:
        return False
    return str(raw).strip().lower() in ("1", "true", "yes", "on")


def set_default_summary_enabled(enabled: bool) -> bool:
    val = bool(enabled)
    cfg_repo.set_app_setting(DEFAULT_SUMMARY_KEY, "1" if val else "0")
    return val


def prefer_owned(*, vault_id: str | None = None, has_owned_bases: bool = False) -> bool:
    """Decide whether Agent knowledge tools should hit owned KB first."""
    mode = get_primary()
    if mode == "vault":
        return False
    if mode == "owned":
        return bool(has_owned_bases)
    # auto: owned if any bases exist (legacy behavior)
    return bool(has_owned_bases)


def get_agent_kb_ids() -> list[str]:
    """Knowledge bases the Agent tool may use; [] means no restriction."""
    raw = cfg_repo.get_app_setting(AGENT_KB_IDS_KEY)
    if not raw:
        return []
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in data:
        kid = str(item or "").strip()
        if kid and kid not in seen:
            seen.add(kid)
            out.append(kid)
    return out


def set_agent_kb_ids(ids: list[str] | None) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in ids or []:
        kid = str(item or "").strip()
        if not kid or kid in seen:
            continue
        seen.add(kid)
        cleaned.append(kid)
    cfg_repo.set_app_setting(AGENT_KB_IDS_KEY, json.dumps(cleaned, ensure_ascii=False))
    return cleaned


def settings_payload() -> dict[str, Any]:
    from knowledge_sidecar.owned.embedding_bind import default_embedding_ref

    stored = get_default_embedding_model()
    effective = default_embedding_ref()
    return {
        "primary": get_primary(),
        "defaultEmbeddingModel": stored,
        "effectiveEmbeddingModel": effective,
        "defaultRerankModel": get_default_rerank_model(),
        "chatModel": get_chat_model(),
        "effectiveChatModel": resolve_chat_model_name(),
        "summaryDefaultEnabled": get_default_summary_enabled(),
        "agentKbIds": get_agent_kb_ids(),
    }
