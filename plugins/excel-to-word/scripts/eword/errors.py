"""统一错误类型：带错误码、可读提示与结构化细节，便于 CLI / Agent 汇报。"""

from __future__ import annotations

from typing import Any


class EwordError(Exception):
    def __init__(
        self,
        message: str,
        *,
        code: str = "ERROR",
        hint: str = "",
        detail: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.hint = hint
        self.detail = detail or {}

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "hint": self.hint,
            "detail": self.detail,
        }