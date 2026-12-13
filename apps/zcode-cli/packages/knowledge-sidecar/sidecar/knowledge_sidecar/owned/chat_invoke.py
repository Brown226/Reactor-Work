"""OpenAI 兼容的 chat 调用：给 sidecar 自己的后台生成能力（图谱抽取、摘要）用。

## 为什么这里要直接发 HTTP

移植过来的 ``evoflow.models.create_chat_model`` 与
``evoflow.context.internal_model_invoke.ainvoke_internal_chat_model`` 都是
**故意留空的桩**（本仓假设「LLM 由上层 agent 负责」），一调用就
``NotImplementedError``，调用方再 except 掉回落启发式。图谱因此永远是启发式
结果：实体类型清一色 ``concept``、关系清一色「相关」。

后台建图跑在 sidecar 的 worker 线程里（与 API 同进程），拿不到 Host 的 agent
运行时，但**拿得到模型配置**：``settings.get_model_spec()`` 返回的
``{model, baseUrl, apiKey}`` 来自 Host 通过 ``kb.models.set`` 下发的 chat 条目。
所以这里用 urllib 直连 OpenAI 兼容端点，语义与 ``models.ModelServiceClient``
的 embedding/rerank 调用完全一致（同一套 UA / Bearer / 错误分类）。

## 失败语义

``ChatInvokeError`` 带上错误码与可读原因；调用方按「模型不可用就回落启发式」
处理，绝不因为模型挂了让建图任务失败。
"""

from __future__ import annotations

import asyncio
import json
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

# 企业服务端模型网关按 User-Agent 做客户端门禁；缺省 urllib UA 会被 401。
_USER_AGENT = "ZCode"

# 调用诊断：每次调用写一行（成功/失败），落在数据根下的 llm-calls.log。
# 为什么不用 logging：sidecar 的 stderr 由 App 主进程接管，开发态只打到启动
# 它的终端里，出问题时根本看不到 —— 一个能被 grep 的文件比日志级别可靠。
_DIAG_FILE = "llm-calls.log"


def _diag(line: str) -> None:
    try:
        from knowledge_sidecar.evoflow.config.paths import resolve_base_dir

        path = resolve_base_dir() / _DIAG_FILE
        stamp = datetime.now().isoformat(timespec="seconds")
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"{stamp} {line}\n")
    except Exception:
        # 诊断本身绝不能影响主流程。
        pass


class ChatInvokeError(RuntimeError):
    """调用失败：带错误码，便于调用方区分「没配置」和「调不通」。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _chat_url(base_url: str) -> str:
    """``https://host`` → ``…/v1/chat/completions``；已带 ``/v1`` 则不重复。"""
    base = str(base_url or "").strip().rstrip("/")
    if not base:
        raise ChatInvokeError("NO_BASE_URL", "模型地址为空")
    if base.endswith("/v1"):
        return f"{base}/chat/completions"
    return f"{base}/v1/chat/completions"


def available(model_spec: dict | None = None) -> bool:
    """是否具备调用条件（有模型名 + 端点）。"""
    from knowledge_sidecar.owned import settings as owned_settings

    spec = model_spec or owned_settings.get_model_spec()
    return bool(spec.get("name") and spec.get("baseUrl"))


def _content_of(body: Any) -> str:
    """从 OpenAI 兼容响应里取正文。

    ``choices[0].message.content`` 是标准位置；少数网关把它包成
    ``[{"type":"text","text":"…"}]``，也一并接住。
    """
    if not isinstance(body, dict):
        raise ChatInvokeError("BAD_RESPONSE", f"响应不是对象：{str(body)[:120]}")
    choices = body.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ChatInvokeError("BAD_RESPONSE", f"响应缺少 choices：{str(body)[:200]}")
    first = choices[0] if isinstance(choices[0], dict) else {}
    message = first.get("message") if isinstance(first.get("message"), dict) else {}
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict)
        ]
        return "".join(parts)
    # 少数实现只回 text 字段。
    if isinstance(first.get("text"), str):
        return first["text"]
    raise ChatInvokeError("BAD_RESPONSE", f"响应里没有正文：{str(body)[:200]}")


def complete(
    messages: list[dict[str, Any]],
    *,
    temperature: float = 0.2,
    max_tokens: int | None = None,
    timeout: float = 90.0,
    model_spec: dict[str, Any] | None = None,
) -> str:
    """同步调用一次 chat/completions，返回正文文本。

    ``model_spec`` 用于临时指定模型（OCR 选了自己的视觉模型时），不传则用
    全局对话模型。
    """
    from knowledge_sidecar.owned import settings as owned_settings

    spec = model_spec or owned_settings.get_model_spec()
    name = str(spec.get("name") or "").strip()
    if not name:
        _diag("FAIL NO_MODEL spec=" + json.dumps(spec, ensure_ascii=False)[:200])
        raise ChatInvokeError("NO_MODEL", "没有可用的对话模型（settings 与 registry 都没有）")
    base_url = str(spec.get("baseUrl") or "").strip()
    url = _chat_url(base_url)
    model = str(spec.get("model") or name).strip() or name

    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        # 建图/摘要都要稳定可解析的 JSON，不要流式。
        "stream": False,
    }
    if max_tokens is not None:
        payload["max_tokens"] = int(max_tokens)

    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": _USER_AGENT,
    }
    api_key = str(spec.get("apiKey") or "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    request = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST"
    )
    started = datetime.now()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8")[:300]
        except Exception:
            pass
        _diag(f"FAIL HTTP_{exc.code} model={model} url={url} detail={detail}")
        raise ChatInvokeError(f"HTTP_{exc.code}", f"{url} 返回 HTTP {exc.code}：{detail}") from exc
    except urllib.error.URLError as exc:
        _diag(f"FAIL NETWORK model={model} url={url} reason={exc.reason}")
        raise ChatInvokeError("NETWORK_UNREACHABLE", f"{url} 不可达：{exc.reason}") from exc
    except TimeoutError as exc:
        _diag(f"FAIL TIMEOUT model={model} url={url} timeout={timeout}s")
        raise ChatInvokeError("TIMEOUT", f"{url} 超时（{timeout}s）") from exc
    except json.JSONDecodeError as exc:
        _diag(f"FAIL BAD_JSON model={model} url={url} err={exc}")
        raise ChatInvokeError("BAD_JSON", f"{url} 响应不是合法 JSON：{exc}") from exc
    elapsed = (datetime.now() - started).total_seconds()
    _diag(f"OK model={model} url={url} {elapsed:.1f}s")
    return _content_of(body)


async def acomplete(
    messages: list[dict[str, Any]],
    *,
    temperature: float = 0.2,
    max_tokens: int | None = None,
    timeout: float = 90.0,
) -> str:
    """异步包装：urllib 是阻塞的，丢到线程池，别卡住建图的事件循环。"""
    return await asyncio.to_thread(
        complete,
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=timeout,
    )


__all__ = ["ChatInvokeError", "available", "complete", "acomplete"]
