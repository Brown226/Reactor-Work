"""Owned knowledge preference settings (primary + default embedding)."""

from __future__ import annotations

import json
import logging
from typing import Any, Literal

from knowledge_sidecar.evoflow.persistence import config_repositories as cfg_repo

logger = logging.getLogger("knowledge_sidecar.owned.settings")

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


def _entry_field(entry: Any, key: str, default: str = "") -> str:
    """registry 条目字段读取。

    移植过来的代码把 ``cfg.models`` 当 list[dict] 用（``row.get("kind")``），
    但本仓的条目是 :class:`ModelConfig` dataclass —— 原来的写法会抛
    AttributeError 再被 except 吞掉，表现出来就是「后台永远解析不到模型名」。
    这里两种形状都认。
    """
    if isinstance(entry, dict):
        value = entry.get(key)
    else:
        value = getattr(entry, key, None)
    return str(value or default).strip()


def _entry_kind(entry: Any) -> str:
    """模型种类（embedding / rerank / chat）。"""
    if isinstance(entry, dict):
        kind = entry.get("kind")
        if kind:
            return str(kind).strip().lower()
        extra = entry.get("extra")
    else:
        extra = getattr(entry, "extra", None)
    if isinstance(extra, dict):
        return str(extra.get("kind") or "").strip().lower()
    return ""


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
            _entry_field(row, "name")
            for row in getattr(cfg, "models", None) or []
            if _entry_kind(row) == "chat"
        }
        if val in chat_names:
            return val
        # 不在目录里也照样保存：目录会随后续 kb.models.set 变化（未登录、换账号、
        # 服务端下架），保存设置这一步不该因此 500。真正调用时
        # get_model_spec() 查不到端点会自然降级，并在日志里看得到。
        if cfg.get_model_config(val) is None:
            logger.warning("对话模型不在当前 registry 里，仍保留设置：%s", val)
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
        # 用户明确选过就用它 —— 哪怕此刻 registry 里还没这条（未登录 / 目录刚变），
        # 也绝不能悄悄换成「第一个 chat 模型」，那会用错模型还不告诉人。
        return configured
    try:
        from knowledge_sidecar.evoflow.config.app_config import get_app_config

        cfg = get_app_config()
        for row in getattr(cfg, "models", None) or []:
            if _entry_kind(row) == "chat":
                return _entry_field(row, "name")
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


# ── 全局默认（2026-12-13）：设置页 → 知识库 ────────────────────────────────
# 检索参数与新建库的能力开关统一放全局，库设置只读展示，避免「每个库各调一套」。
DEFAULT_RETRIEVAL_K_KEY = "knowledge.owned.default_retrieval_k"
DEFAULT_CONTEXT_BUDGET_KEY = "knowledge.owned.default_context_char_budget"
DEFAULT_VECTOR_ENABLED_KEY = "knowledge.owned.default_vector_enabled"
DEFAULT_GRAPH_ENABLED_KEY = "knowledge.owned.default_graph_enabled"
DEFAULT_WIKI_ENABLED_KEY = "knowledge.owned.default_wiki_enabled"
# 图片 / 扫描件 OCR：开启后复用当前对话模型的视觉能力，不单独选模型。
OCR_ENABLED_KEY = "knowledge.owned.ocr_enabled"
# OCR 用的视觉模型（chat 条目名）；空 = 跟随当前对话模型。
OCR_MODEL_KEY = "knowledge.owned.ocr_model"
# 全局分块默认值（0 表示不覆盖模型推荐窗口）。
DEFAULT_CHUNK_SIZE_KEY = "knowledge.owned.default_chunk_size"
DEFAULT_CHUNK_OVERLAP_KEY = "knowledge.owned.default_chunk_overlap"
# FTS 切词方案签名（jieba / bigram）。与当前运行环境不一致时全库重建关键词索引。
FTS_TOKENIZER_SIG_KEY = "knowledge.owned.fts_tokenizer_signature"

_RETRIEVAL_K_DEFAULT = 6
_CONTEXT_BUDGET_DEFAULT = 12000


def _get_int(key: str, default: int, lo: int, hi: int) -> int:
    raw = cfg_repo.get_app_setting(key)
    try:
        value = int(str(raw).strip()) if raw is not None else default
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, value))


def _get_bool(key: str, default: bool) -> bool:
    raw = cfg_repo.get_app_setting(key)
    if raw is None:
        return default
    return str(raw).strip().lower() in ("1", "true", "yes", "on")


def _set_bool(key: str, value: bool) -> bool:
    val = bool(value)
    cfg_repo.set_app_setting(key, "1" if val else "0")
    return val


def get_default_retrieval_k() -> int:
    return _get_int(DEFAULT_RETRIEVAL_K_KEY, _RETRIEVAL_K_DEFAULT, 1, 20)


def set_default_retrieval_k(value: int) -> int:
    val = max(1, min(20, int(value)))
    cfg_repo.set_app_setting(DEFAULT_RETRIEVAL_K_KEY, str(val))
    return val


def get_default_context_budget() -> int:
    return _get_int(DEFAULT_CONTEXT_BUDGET_KEY, _CONTEXT_BUDGET_DEFAULT, 500, 50000)


def set_default_context_budget(value: int) -> int:
    val = max(500, min(50000, int(value)))
    cfg_repo.set_app_setting(DEFAULT_CONTEXT_BUDGET_KEY, str(val))
    return val


def get_default_vector_enabled() -> bool:
    return _get_bool(DEFAULT_VECTOR_ENABLED_KEY, True)


def set_default_vector_enabled(enabled: bool) -> bool:
    return _set_bool(DEFAULT_VECTOR_ENABLED_KEY, enabled)


def get_default_graph_enabled() -> bool:
    return _get_bool(DEFAULT_GRAPH_ENABLED_KEY, False)


def set_default_graph_enabled(enabled: bool) -> bool:
    return _set_bool(DEFAULT_GRAPH_ENABLED_KEY, enabled)


def get_default_wiki_enabled() -> bool:
    return _get_bool(DEFAULT_WIKI_ENABLED_KEY, False)


def set_default_wiki_enabled(enabled: bool) -> bool:
    return _set_bool(DEFAULT_WIKI_ENABLED_KEY, enabled)


def get_ocr_enabled() -> bool:
    """图片 / 扫描件 OCR 总开关（默认关，避免误把图片发给模型）。"""
    return _get_bool(OCR_ENABLED_KEY, False)


def set_ocr_enabled(enabled: bool) -> bool:
    return _set_bool(OCR_ENABLED_KEY, enabled)


def get_default_chunk_size() -> int:
    """全局分块大小；0 = 不覆盖，继续按向量模型的推荐窗口走。"""
    return _get_int(DEFAULT_CHUNK_SIZE_KEY, 0, 0, 8192)


def set_default_chunk_size(value: int) -> int:
    val = max(0, min(8192, int(value)))
    cfg_repo.set_app_setting(DEFAULT_CHUNK_SIZE_KEY, str(val))
    return val


def get_default_chunk_overlap() -> int:
    return _get_int(DEFAULT_CHUNK_OVERLAP_KEY, 0, 0, 8191)


def get_fts_tokenizer_signature() -> str:
    """上次建索引用的切词方案；空字符串 = 本机从未记录过。"""
    try:
        raw = cfg_repo.get_app_setting(FTS_TOKENIZER_SIG_KEY)
    except Exception:
        return ""
    return str(raw or "").strip()


def set_fts_tokenizer_signature(value: str) -> str:
    sig = str(value or "").strip()
    cfg_repo.set_app_setting(FTS_TOKENIZER_SIG_KEY, sig or None)
    return sig


def set_default_chunk_overlap(value: int) -> int:
    val = max(0, min(8191, int(value)))
    cfg_repo.set_app_setting(DEFAULT_CHUNK_OVERLAP_KEY, str(val))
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
        # 全局默认：检索参数 + 新建库的能力开关（库设置里只读展示）。
        "defaultRetrievalK": get_default_retrieval_k(),
        "defaultContextCharBudget": get_default_context_budget(),
        "defaultVectorEnabled": get_default_vector_enabled(),
        "defaultGraphEnabled": get_default_graph_enabled(),
        "defaultWikiEnabled": get_default_wiki_enabled(),
        "ocrEnabled": get_ocr_enabled(),
        "ocrModel": get_ocr_model(),
        "defaultChunkSize": get_default_chunk_size(),
        "defaultChunkOverlap": get_default_chunk_overlap(),
        "agentKbIds": get_agent_kb_ids(),
        # 后台真正要用的「模型名 + 端点」。密钥**不出进程**：这里只回
        # hasApiKey 供界面显示「已带凭据」，绝不把 apiKey 交给渲染层。
        "modelSpec": _public_model_spec(get_model_spec()),
    }


def _public_model_spec(spec: dict) -> dict:
    """settings RPC 的可见版本：去掉 apiKey，只留一个布尔标记。"""
    if not spec:
        return {}
    return {
        "name": _entry_field(spec, "name"),
        "model": _entry_field(spec, "model"),
        "baseUrl": _entry_field(spec, "baseUrl"),
        "hasApiKey": bool(_entry_field(spec, "apiKey")),
    }


# ── 2026-12-13：模型下发（Host → sidecar）────────────────────────────────────
# 背景：/models 路由在「请求上下文」里能看到 chatModels，但后台 worker（建图/摘要）
# 里 resolve_chat_model_name() 读的是 settings.json，那里没有模型、也没有凭据，
# 于是永远回落到启发式抽取（实体类型全是 concept）。
# 这里把「选中的模型 + 地址 + key」落到 settings.json，worker 就能用真模型。
MODEL_SPEC_KEY = "knowledge.owned.model_spec"


def _explicit_model_spec() -> dict:
    """只读用户/Host 显式写入的那份 spec（不推断）。"""
    try:
        raw = cfg_repo.get_app_setting(MODEL_SPEC_KEY)
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    name = _entry_field(raw, "name")
    if not name:
        return {}
    return {
        "name": name,
        "model": _entry_field(raw, "model", name) or name,
        "baseUrl": _entry_field(raw, "baseUrl"),
        "apiKey": _entry_field(raw, "apiKey"),
    }


def get_model_spec() -> dict:
    """后台生成能力实际要用的模型：``{name, model, baseUrl, apiKey}``。

    两级来源，先显式后推断：

    1. 设置页保存的 spec（``knowledge.owned.model_spec``）—— 用户亲手选的；
    2. registry 里的 chat 条目 —— Host 通过 ``kb.models.set`` 下发的目录本来
       就带 baseUrl/apiKey（企业网关地址与密钥），后台 worker 与 API 同进程，
       直接读内存 registry 即可。

    第 2 级是关键：以前只认第 1 级，而 UI 从来只保存模型名，于是后台拿不到
    端点与密钥，图谱抽取只能回落启发式（实体类型清一色 ``concept``）。
    """
    explicit = _explicit_model_spec()
    if explicit.get("baseUrl") and explicit.get("apiKey"):
        return explicit

    name = explicit.get("name") or resolve_chat_model_name()
    if not name:
        return explicit

    entry = None
    try:
        from knowledge_sidecar.evoflow.config.app_config import get_app_config

        entry = get_app_config().get_model_config(name)
    except Exception:
        entry = None

    spec = {
        "name": name,
        "model": explicit.get("model") or name,
        "baseUrl": explicit.get("baseUrl") or "",
        "apiKey": explicit.get("apiKey") or "",
    }
    if entry is not None:
        # registry 的 model 才是要发给服务端的真实 id（name 只是本地展示名）。
        spec["model"] = _entry_field(entry, "model", name) or name
        spec["baseUrl"] = spec["baseUrl"] or _entry_field(entry, "base_url")
        spec["apiKey"] = spec["apiKey"] or _entry_field(entry, "api_key")
    return spec


def set_model_spec(spec: dict | None) -> dict:
    """写入模型配置。传空则清空（回退到 registry 推断）。"""
    if not spec or not _entry_field(spec, "name"):
        cfg_repo.set_app_setting(MODEL_SPEC_KEY, None)
        return {}
    name = _entry_field(spec, "name")
    payload = {
        "name": name,
        "model": _entry_field(spec, "model", name) or name,
        "baseUrl": _entry_field(spec, "baseUrl"),
        "apiKey": _entry_field(spec, "apiKey"),
    }
    cfg_repo.set_app_setting(MODEL_SPEC_KEY, payload)
    return payload


def get_ocr_model() -> str:
    """OCR 指定的视觉模型名；空字符串 = 跟随对话模型。"""
    try:
        raw = cfg_repo.get_app_setting(OCR_MODEL_KEY)
    except Exception:
        return ""
    return str(raw or "").strip()


def set_ocr_model(name: str | None) -> str:
    value = str(name or "").strip()
    cfg_repo.set_app_setting(OCR_MODEL_KEY, value or None)
    return value


def get_model_spec_by_name(name: str) -> dict:
    """按名字解析一个 chat 条目的 ``{name, model, baseUrl, apiKey}``。

    找不到条目时退回当前对话模型的端点与密钥（大多数情况是同一个网关）。
    """
    base = get_model_spec()
    wanted = str(name or "").strip()
    if not wanted or wanted == str(base.get("name") or "").strip():
        return base
    spec = {
        "name": wanted,
        "model": wanted,
        "baseUrl": base.get("baseUrl") or "",
        "apiKey": base.get("apiKey") or "",
    }
    try:
        from knowledge_sidecar.evoflow.config.app_config import get_app_config

        entry = get_app_config().get_model_config(wanted)
    except Exception:
        entry = None
    if entry is not None:
        spec["model"] = _entry_field(entry, "model", wanted) or wanted
        spec["baseUrl"] = spec["baseUrl"] or _entry_field(entry, "base_url")
        spec["apiKey"] = spec["apiKey"] or _entry_field(entry, "api_key")
    return spec


def get_ocr_model_spec() -> dict:
    """OCR 实际要用的模型：显式指定的视觉模型，否则跟随对话模型。"""
    return get_model_spec_by_name(get_ocr_model())
