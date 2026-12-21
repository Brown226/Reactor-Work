"""项目配置：默认值对齐源程序 ExcelToWord/App.config，可用 profile JSON 覆盖。"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any

DEFAULT: dict[str, Any] = {
    "name": "default",
    "description": "",
    "excel": {
        "header_row": 1,
        "sheet_name": "",
        "skip_empty_rows": True,
        "external_code_column": "外部编码",
        "split_count": 19,
    },
    "output": {
        "filename_format": "{外部编码}{版本}{图纸状态}{ } ({内部编码})",
        "filename_field": "",
        "conflict": "overwrite",
        "extension": ".docx",
    },
    "word": {
        "enable_placeholder_replacement": True,
        "replace_embedded_excel": True,
        "refresh_ole": False,
    },
}


def _merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    out = deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def load_profile(path: str | Path | None) -> dict[str, Any]:
    if not path:
        return deepcopy(DEFAULT)
    profile_path = Path(path)
    if not profile_path.is_file():
        from .errors import EwordError

        raise EwordError(
            f"profile 不存在: {profile_path}",
            code="PROFILE_MISSING",
            hint="用 --profile 指定项目 profile，或省略使用内置默认配置。",
        )
    raw = json.loads(profile_path.read_text(encoding="utf-8"))
    profile = _merge(DEFAULT, raw)
    profile["_path"] = str(profile_path.resolve())
    return profile


def dump_profile(profile: dict[str, Any]) -> str:
    clean = {k: v for k, v in profile.items() if not k.startswith("_")}
    return json.dumps(clean, ensure_ascii=False, indent=2)