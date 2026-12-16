"""CAD 执行层：模板扫描 + 出图填充（COM/pywin32）。"""

from __future__ import annotations

from .com import CadError, CadSession
from .core import TemplateInfo, probe_environment

__all__ = [
    "CadError",
    "CadSession",
    "TemplateInfo",
    "probe_environment",
]