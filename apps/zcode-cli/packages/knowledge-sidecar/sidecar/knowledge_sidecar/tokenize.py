"""中文分词：写入与查询必须用同一套切词，否则 FTS5 永远命中不了。

## 为什么单独抽出来

早期版本写入时用 jieba 切成「材料 复验 不合格」，查询时却拿整串
「材料复验不合格怎么处理」去做 FTS5 短语匹配 —— 短语匹配要求 token 严格相邻，
而原文里「材料」后面是「必须」不是「复验」，于是**一条都命中不了**。
这个 bug 在只有向量检索时看不出来（向量照样能召回），一旦关掉向量就完全失效。

把切词抽成独立模块，让 `pipeline`（写入）和 `search`（查询）共用同一份逻辑，
是避免这类「两侧不一致」的结构性做法。

## jieba 缺失时怎么办

2026-12-13 起改成**中文二元组（bigram）兜底**，不再退化成整段匹配：

- 连续中文按两字滑窗切：`材料复验不合格` → `材料 料复 复验 验不 不合 合格`；
- 英文 / 数字按连续 alnum 串保留；
- 写入侧与查询侧共用同一函数，所以 bigram 能互相命中。

这样即使运行环境没装 jieba，中文关键词召回仍然可用（召回略糙、精度靠向量层
补救），不会出现「关掉向量就搜不到中文」。
"""

from __future__ import annotations

import logging
import re

logger = logging.getLogger("knowledge_sidecar.tokenize")

_jieba_ready: bool | None = None

_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")
_ASCII_RUN_RE = re.compile(r"[A-Za-z0-9_]+")


def jieba_available() -> bool:
    """jieba 是否可用（首次调用会尝试导入并缓存结果）。"""
    global _jieba_ready
    if _jieba_ready is None:
        try:
            import jieba  # noqa: F401,PLC0415

            _jieba_ready = True
        except ImportError:
            _jieba_ready = False
            logger.info(
                "jieba 未安装，中文 FTS 使用二元组兜底（召回可用，精度略低于分词）"
            )
    return _jieba_ready


def _fallback_tokens(text: str) -> list[str]:
    """无 jieba 时的兜底切词：中文 bigram + 英文/数字整串。"""
    tokens: list[str] = []
    for part in re.split(r"([\u4e00-\u9fff]+)", text or ""):
        if not part:
            continue
        if _CJK_RUN_RE.fullmatch(part):
            if len(part) == 1:
                tokens.append(part)
            else:
                tokens.extend(part[i : i + 2] for i in range(len(part) - 1))
            continue
        tokens.extend(m.group(0) for m in _ASCII_RUN_RE.finditer(part))
    return tokens


def tokenize(text: str) -> str:
    """把文本切成空格连接的词串，供 FTS5 的 unicode61 tokenizer 索引。"""
    if not text:
        return ""
    if not jieba_available():
        return " ".join(_fallback_tokens(text))
    import jieba  # noqa: PLC0415

    return " ".join(jieba.cut(text))


def tokenizer_signature() -> str:
    """当前 FTS 切词方案的名字，用来判断索引是否需要重建。

    写入侧把切好的词串存进 FTS；两种方案切出来的 token 不同（jieba 会合并成
    「变压器」，bigram 只有「变压」「压器」），所以**换方案后旧索引就匹配不上**。
    把签名落库，启动时对比一次即可知道要不要重建。
    """
    return "jieba" if jieba_available() else "bigram"


def query_tokens(query: str) -> list[str]:
    """把查询切成 token 列表，供拼 FTS5 的 OR 表达式。

    与 `tokenize` 的差别：这里丢掉标点和空白 token —— 查询里的「，」「？」这类
    符号拼进 MATCH 会让 FTS5 语法报错。
    """
    raw = tokenize((query or "").strip())
    if not raw:
        return []
    tokens: list[str] = []
    for token in raw.split():
        cleaned = "".join(ch for ch in token if ch.isalnum() or ch == "_")
        if cleaned:
            tokens.append(cleaned)
    return tokens


__all__ = ["jieba_available", "query_tokens", "tokenize", "tokenizer_signature"]
