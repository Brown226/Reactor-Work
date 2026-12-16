"""CAD 环境与模板信息定义。出图与扫描均走 COM（pywin32）。"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..errors import DgenError


class CadError(DgenError):
    def __init__(self, message: str, **kwargs: Any) -> None:
        kwargs.setdefault("code", "CAD_ERROR")
        super().__init__(message, **kwargs)


@dataclass
class TemplateInfo:
    path: str
    name: str
    blocks: dict[str, list[str]] = field(default_factory=dict)
    references: list[str] = field(default_factory=list)
    error: str = ""

    def attrs(self, block: str) -> list[str]:
        return self.blocks.get(block, [])

    def has_block(self, block: str) -> bool:
        return block in self.blocks

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "name": self.name,
            "blocks": {k: sorted(v) for k, v in self.blocks.items()},
            "references": sorted(set(self.references)),
            "error": self.error,
        }


def probe_environment(profile: dict[str, Any]) -> dict[str, Any]:
    """体检：Python 依赖、COM 可用性、模板目录。"""
    report: dict[str, Any] = {"ok": True, "checks": []}

    def add(name: str, ok: bool, detail: str) -> None:
        report["checks"].append({"name": name, "ok": ok, "detail": detail})
        if not ok:
            report["ok"] = False

    for module in ("openpyxl", "win32com"):
        try:
            __import__(module)
            add(f"python:{module}", True, "已安装")
        except ImportError:
            add(f"python:{module}", False, "缺失，无法连接 AutoCAD / 读写 Excel")

    template_dir = profile["template"].get("dir", "")
    if template_dir:
        path = Path(template_dir)
        add("模板目录", path.is_dir(), str(path))
    else:
        add("模板目录", False, "profile.template.dir 未配置")

    report["python"] = sys.version.split()[0]
    return report