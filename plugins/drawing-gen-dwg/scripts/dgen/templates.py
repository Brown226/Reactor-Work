"""模板资产：目录索引、属性扫描（COM）、缓存。

模板目录就是配置：新增项目或幅面，把 DWG 丢进目录即可，不用改代码。
扫描走 COM（与出图同一 AutoCAD 会话），不依赖 accoreconsole——
Core Console 对本批部分加长幅面模板会卡死，COM 可正常打开。
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Iterable

from .cad import CadSession, TemplateInfo
from .errors import DgenError

CACHE_VERSION = 2
_LOCK = threading.Lock()


def _cache_root() -> Path:
    base = os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()
    root = Path(base) / "dgen" / "cache"
    try:
        root.mkdir(parents=True, exist_ok=True)
    except OSError:
        root = Path(tempfile.gettempdir()) / "dgen-cache"
        root.mkdir(parents=True, exist_ok=True)
    return root


def _cache_file(directory: Path, block: str) -> Path:
    key = hashlib.sha1(f"{directory}|{block}".encode("utf-8")).hexdigest()[:16]
    return _cache_root() / f"templates-{key}.json"


def list_templates(directory: str | Path) -> list[Path]:
    path = Path(directory)
    if not path.is_dir():
        raise DgenError(
            f"模板目录不存在: {path}",
            code="TEMPLATE_DIR_MISSING",
            hint="检查 profile.template.dir，或命令行 --templates 指向放 DWG 模板的目录。",
        )
    files = [p for p in path.iterdir() if p.is_file() and p.suffix.lower() == ".dwg"]
    return sorted(files, key=lambda p: p.name.lower())


def _load_cache(cache_path: Path) -> dict[str, Any]:
    if not cache_path.is_file():
        return {}
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if data.get("version") != CACHE_VERSION:
        return {}
    return data


def _signature(path: Path) -> dict[str, float]:
    stat = path.stat()
    return {"mtime": round(stat.st_mtime, 3), "size": stat.st_size}


def scan_templates(
    directory: str | Path,
    *,
    block: str = "标题栏",
    session: CadSession | None = None,
    refresh: bool = False,
    log=lambda *_a, **_k: None,
) -> dict[str, TemplateInfo]:
    """扫描目录内全部 DWG，返回 {文件名: TemplateInfo}。命中缓存则跳过解析。"""
    files = list_templates(directory)
    if not files:
        raise DgenError(
            f"模板目录里没有 DWG: {directory}",
            code="TEMPLATE_EMPTY",
        )

    cache_path = _cache_file(Path(directory).resolve(), block)
    cache = {} if refresh else _load_cache(cache_path)
    cached_files: dict[str, Any] = cache.get("files", {})

    results: dict[str, TemplateInfo] = {}
    pending: list[Path] = []
    for path in files:
        sig = _signature(path)
        entry = cached_files.get(path.name)
        if (
            entry
            and entry.get("mtime") == sig["mtime"]
            and entry.get("size") == sig["size"]
        ):
            results[path.name] = TemplateInfo(
                path=str(path.resolve()),
                name=path.name,
                blocks={k: list(v) for k, v in entry.get("blocks", {}).items()},
                references=list(entry.get("references", [])),
                error=entry.get("error", ""),
            )
        else:
            pending.append(path)

    if pending:
        log(f"解析模板 {len(pending)} 份（缓存命中 {len(results)} 份）")
        own_session = None
        if session is None:
            session = CadSession(visible=False)
            own_session = session
        try:
            total = len(pending)
            for order, path in enumerate(pending, 1):
                started = time.time()
                info = _scan_one(session, path, block)
                results[info.name] = info
                cost = time.time() - started
                if info.error:
                    log(f"  [{order}/{total}] ✗ {info.name}（{cost:.1f}s）{info.error}")
                else:
                    cached_files[info.name] = {
                        **_signature(path),
                        "blocks": info.blocks,
                        "references": sorted(set(info.references)),
                    }
                    log(
                        f"  [{order}/{total}] ✓ {info.name}（{cost:.1f}s，"
                        f"{len(info.blocks)} 个块）"
                    )
                # 逐份落盘：中途中断也不丢已扫结果
                with _LOCK:
                    _save_cache(cache_path, Path(directory).resolve(), block, cached_files)
        finally:
            if own_session is not None:
                own_session.close()

    return {name: results[name] for name in sorted(results, key=str.lower)}


def _scan_one(session: CadSession, path: Path, block: str) -> TemplateInfo:
    info = TemplateInfo(path=str(path.resolve()), name=path.name)
    try:
        data = session.scan_template(str(path), block=block)
        info.blocks = data["blocks"]
        info.references = data.get("references", [])
    except DgenError as exc:
        info.error = exc.message
    except Exception as exc:  # pragma: no cover - 单份失败不影响整批
        info.error = repr(exc)
    return info


def _save_cache(cache_path: Path, directory: Path, block: str, files: dict[str, Any]) -> None:
    payload = {
        "version": CACHE_VERSION,
        "directory": str(directory),
        "block": block,
        "files": files,
    }
    try:
        cache_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except OSError:
        pass


def resolve_template(
    index: dict[str, TemplateInfo],
    name: str,
) -> TemplateInfo | None:
    if name in index:
        return index[name]
    lowered = {k.lower(): v for k, v in index.items()}
    return lowered.get(name.lower())


def coverage(
    infos: Iterable[TemplateInfo], block: str
) -> dict[str, Any]:
    """汇总模板属性覆盖：只统计含目标块且未出错的模板。"""
    all_infos = [i for i in infos if not i.error and i.has_block(block)]
    if not all_infos:
        return {"templates": 0, "common": [], "union": [], "by_template": {}}

    sets = {info.name: set(info.attrs(block)) for info in all_infos}
    common = set.intersection(*sets.values()) if sets else set()
    union = set.union(*sets.values()) if sets else set()
    return {
        "templates": len(all_infos),
        "common": sorted(common),
        "union": sorted(union),
        "by_template": {name: sorted(vals) for name, vals in sorted(sets.items())},
    }