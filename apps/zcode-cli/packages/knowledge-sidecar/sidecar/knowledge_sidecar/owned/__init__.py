"""本地优先（owned）知识库：SQLite 存储、分块、索引与检索的唯一实现层。

移植自 EvoFlow ``evoflow.knowledge.owned``；本仓按需裁剪：
- 不移植本地 sentence-transformers 嵌入（bundled / embed_client / embed_worker），
  嵌入与重排统一走内网 HTTP 服务（见 docs/未完成/未完成-知识库-sidecar-与检索链路-spec-v1.md §2.2）；
- ``_KNOWN_DIMS`` 内联在 ``embedding/registry.py``，未拆出 ``dims.py``。

对外入口保持与上游一致的语义：``service`` 是业务门面，``worker`` 提供后台索引任务。
"""

from __future__ import annotations

from . import service as service
from .worker import ensure_owned_kb_worker_started

__all__ = ["service", "ensure_owned_kb_worker_started"]
