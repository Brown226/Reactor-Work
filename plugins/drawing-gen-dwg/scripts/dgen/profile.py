"""项目 profile：承载全部业务规则，换项目只换 profile。

profile 里没有的键一律取 DEFAULT，保证旧 profile 不因新增键失效。
"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any

DEFAULT: dict[str, Any] = {
    "name": "default",
    "description": "",
    "excel": {
        "header_scan_rows": 1,
        "sheet_index": 0,
        # 列名别名：规范列名 → 可能出现的表头写法
        "columns": {},
        # 缺任一列即判定清单不可用
        "required": ["工程号", "外部编码", "版本", "图纸状态", "图号", "图幅"],
        # 清单里必须存在的列（用于生成文件名与模板检索）
        "optional": ["子项号", "子项名称", "子项名称英文", "图名", "英文图名", "比例", "张数", "图纸方向"],
    },
    "template": {
        "dir": "",
        "file": "{工程号}_{图幅}{方向}.dwg",
        "block": "标题栏",
        "direction_suffix": "_H",
        "direction_column": "图纸方向",
        "direction_value": "H",
        # 图幅字符串 → 模板文件名里的写法
        "sheet_map": {"/": "_"},
        # 模板资产缺失时是否直接报错（False 时只跳过该行）
        "strict": False,
    },
    "attributes": {
        "copy": [
            "工程号",
            "子项号",
            "子项名称",
            "子项名称英文",
            "图号",
            "图名",
            "英文图名",
            "图幅",
            "比例",
        ],
        "external_code": {
            "column": "外部编码",
            "tag": "T{i}",
            "width": 19,
        },
        "sheet_count": {"total": "共几张", "index": "第几张"},
        "revision": {
            "column": "版本",
            "tags": ["A", "B", "C", "D"],
        },
        "discipline": {
            "column": "图号",
            "rules": {},
        },
        "scale": {"column": "比例", "variable": "DIMSCALE"},
    },
    "text": {
        "wrap": {"图名": 32, "英文图名": 50},
        "break": "\\P",
    },
    "output": {
        "dir": "excel_dir",
        "filename": "{外部编码}{版本}{图纸状态} ({图号})",
        "filename_multi": "{外部编码}{版本}{图纸状态}{index}@{total} ({图号})",
        "conflict": "skip",
        "encoding": "gbk",
    },
    "cad": {
        "visible": False,
        "startup_delay": 5.0,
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


def load_profile(path: str | Path) -> dict[str, Any]:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    profile = _merge(DEFAULT, raw)
    profile["_path"] = str(Path(path).resolve())
    return profile


def dump_profile(profile: dict[str, Any]) -> str:
    clean = {k: v for k, v in profile.items() if not k.startswith("_")}
    return json.dumps(clean, ensure_ascii=False, indent=2)