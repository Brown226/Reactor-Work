"""COM 执行层：移植 ExcelToDwg 源码 MainForm.GenerateDwg 的完整流程。

与源码一致：
1. 优先复用已运行 AutoCAD，未运行则后台创建；
2. Open 模板 → 先把块定义里「图名/英文图名」设为多行属性；
3. ATTSYNC 同步块定义；
4. 先搜图纸空间、再搜模型空间的同名块引用；
5. 属性优先写 MTextAttribute.Contents，否则写 TextString；
6. 图名/英文图名按字符数智能换行（空格优先，无空格硬切）；
7. 版本按 A..当前版次累加；
8. DIMSCALE 取比例后段；
9. SaveAs 后关闭文档。

COM 实例串行复用，不在同一进程内并发多个 AutoCAD。
"""

from __future__ import annotations

import time
from typing import Any

from ..errors import DgenError

try:
    import pythoncom
    import win32com.client
    from pywintypes import com_error as ComError
except ImportError:  # pragma: no cover - 离线环境缺 pywin32
    pythoncom = None
    win32com = None
    ComError = Exception  # type: ignore


class CadError(DgenError):
    def __init__(self, message: str, **kwargs: Any) -> None:
        kwargs.setdefault("code", "CAD_ERROR")
        super().__init__(message, **kwargs)


class CadSession:
    """一次 AutoCAD COM 会话，复用同一个应用实例。

    实测（AutoCAD 2019）：
    - 冷启动到能打开文档约 50s，热态每份模板 Open 1~3s；
    - ``Documents.Open(path, False)`` 传第二参数会让后续 ``doc.Close`` 解析失败，
      报 ``AttributeError('Open.Close')``，文档关不掉而不断堆积，最后 AutoCAD
      满核且一律返回 RPC_E_CALL_REJECTED。因此这里统一用单参数 Open +
      ``app.ActiveDocument`` 取文档，并在每份前清理残留文档。
    """

    def __init__(
        self,
        *,
        visible: bool = False,
        startup_timeout: float = 180.0,
        keep_alive: bool = True,
    ) -> None:
        if win32com is None:
            raise CadError(
                "缺少 pywin32，无法连接 AutoCAD",
                hint="离线环境随插件目录下发 pywin32 wheel；本插件需要 Windows + 已安装 AutoCAD。",
                code="DEP_MISSING",
            )
        pythoncom.CoInitialize()
        self._created = False
        self._keep_alive = keep_alive
        self.app = self._connect(startup_timeout)
        self.app.Visible = bool(visible)

    def _connect(self, startup_timeout: float):
        try:
            return win32com.client.GetActiveObject("AutoCAD.Application")
        except Exception:
            pass

        app = win32com.client.Dispatch("AutoCAD.Application")
        self._created = True
        # Dispatch 返回时 AutoCAD 未必已就绪，轮询到能响应为止
        deadline = time.time() + startup_timeout
        last_error = ""
        while time.time() < deadline:
            try:
                app.Version
                return app
            except Exception as exc:  # 启动过程中 COM 会抛 RPC_E_CALL_REJECTED
                last_error = str(exc)
                time.sleep(2.0)
        raise CadError(
            f"AutoCAD 启动超时（{startup_timeout:.0f}s）",
            code="CAD_START_TIMEOUT",
            hint="确认本机已安装 AutoCAD 且能正常启动；首次启动较慢可调大 startup_timeout。",
            detail={"last_error": last_error},
        )

    # ---- 文档开关：统一入口，规避 pywin32 后期绑定的 Close 解析问题 ----

    def _retry(self, func, *args, attempts: int = 8, delay: float = 1.0):
        """AutoCAD 忙时会抛 RPC_E_CALL_REJECTED，短暂等待后重试。"""
        last = None
        for _ in range(attempts):
            try:
                return func(*args)
            except ComError as exc:
                last = exc
                if getattr(exc, "hresult", 0) != -2147418111:
                    raise
                time.sleep(delay)
        raise last if last else RuntimeError("COM 调用失败")

    def _close_all(self) -> None:
        try:
            for _ in range(self.app.Documents.Count):
                self.app.Documents.Item(0).Close(False)
        except Exception:
            pass

    def _open(self, path: str):
        self._close_all()
        self._retry(self.app.Documents.Open, path)
        return self.app.ActiveDocument

    @staticmethod
    def _close(doc) -> None:
        try:
            doc.Close(False)
        except Exception:
            try:
                doc.Close()
            except Exception:
                pass

    # ---- 块定义：把指定属性改为多行 ----

    @staticmethod
    def _set_mtext_def(doc: Any, block: str, tag: str) -> None:
        try:
            blocks = doc.Blocks
            block_def = blocks.Item(block)
            for i in range(block_def.Count):
                ent = block_def.Item(i)
                if ent.ObjectName == "AcDbAttributeDefinition" and ent.TagString == tag:
                    try:
                        ent.IsMTextAttribute = True
                    except Exception:
                        # 某些载体/旧版 AutoCAD 不允许写该属性；后续 TextString 分支仍可写入 \P 换行
                        pass
                    return
        except Exception:
            # 模板属性已是多行或块定义访问失败时忽略
            pass

    # ---- 空间遍历找块引用 ----

    @staticmethod
    def _search(space: Any, block: str, params: dict[str, str]) -> Any:
        for i in range(space.Count):
            ent = space.Item(i)
            try:
                if ent.ObjectName != "AcDbBlockReference":
                    continue
                if ent.Name.lower() != block.lower():
                    continue
                if not ent.HasAttributes:
                    continue
                attrs = ent.GetAttributes()
                for attr in attrs:
                    tag = attr.TagString
                    if tag in params:
                        value = params[tag]
                        try:
                            CadSession._write_attr(attr, value)
                        except Exception:
                            # 与源码一致：单个属性写失败不阻断其它属性
                            continue
                return ent
            except Exception:
                continue
        return None

    @staticmethod
    def _write_attr(attr: Any, value: str) -> None:
        try:
            if attr.IsMTextAttribute:
                attr.MTextAttribute.Contents = value
                return
        except Exception:
            pass
        attr.TextString = value

    # ---- 单行主流程 ----

    def fill_one(
        self,
        template: str,
        target: str,
        params: dict[str, str],
        *,
        block: str,
        dimscale: float,
    ) -> dict[str, Any]:
        doc = self._open(template)
        time.sleep(0.3)
        started = time.time()
        try:
            self._set_mtext_def(doc, block, "图名")
            self._set_mtext_def(doc, block, "英文图名")

            # ATTSYNC：按名称同步块定义到块引用（_N 名称，_Y 确认更新）
            doc.SendCommand(f"_.ATTSYNC _N {block} _Y\n")
            time.sleep(2)

            ref = self._search(doc.PaperSpace, block, params)
            if ref is None:
                ref = self._search(doc.ModelSpace, block, params)
            if ref is None:
                raise CadError(
                    f"未找到名为「{block}」的属性块",
                    code="BLOCK_NOT_FOUND",
                    hint="用 template scan 查看模板实际块名，或在 profile.template.block 改块名。",
                )

            # 版本累加：A..当前版次，同名属性填同名字母
            revision = (params.get("版本", "") or "").strip().upper()
            if len(revision) == 1 and "A" <= revision <= "Z":
                for letter in (chr(ord("A") + i) for i in range(ord(revision) - ord("A") + 1)):
                    self._set_attr_by_tag(ref, letter, letter)

            if dimscale and dimscale > 0:
                doc.SetVariable("DIMSCALE", dimscale)

            time.sleep(0.3)
            self._retry(doc.SaveAs, target)
            time.sleep(0.3)
        finally:
            self._close(doc)
            time.sleep(0.2)

        return {"blocks": 1, "attrs": len(params), "elapsed": round(time.time() - started, 2)}

    @staticmethod
    def _set_attr_by_tag(ref: Any, tag: str, value: str) -> None:
        if not ref.HasAttributes:
            return
        for attr in ref.GetAttributes():
            if attr.TagString == tag:
                CadSession._write_attr(attr, value)
                return

    def scan_template(self, dwg: str, block: str = "标题栏") -> dict[str, Any]:
        """打开模板，只读出目标块的属性定义（不遍历图形空间）。

        早期版本会逐个访问空间实体收集块引用，遇到实体多的加长幅面图纸时
        会产生上万次 COM 往返、单份扫描拖到几分钟。块引用对出图无用处，
        这里直接跳过。
        """
        doc = self._open(dwg)
        blocks: dict[str, list[str]] = {}
        try:
            try:
                blk = doc.Blocks.Item(block)
                tags: list[str] = []
                for j in range(blk.Count):
                    ent = blk.Item(j)
                    if ent.ObjectName == "AcDbAttributeDefinition":
                        tags.append(ent.TagString)
                if tags:
                    blocks[blk.Name] = sorted(set(tags))
            except ComError:
                pass
            # 目标块不在时，退一步看模板里有没有别的带属性的块
            if not blocks:
                count = min(doc.Blocks.Count, 80)
                for i in range(count):
                    blk = doc.Blocks.Item(i)
                    name = blk.Name
                    if name.startswith("*"):
                        continue
                    tags = []
                    for j in range(blk.Count):
                        ent = blk.Item(j)
                        if ent.ObjectName == "AcDbAttributeDefinition":
                            tags.append(ent.TagString)
                    if tags:
                        blocks[name] = sorted(set(tags))
        finally:
            self._close(doc)
        return {"blocks": blocks, "references": []}

    def close(self) -> None:
        """默认保留 AutoCAD 热实例；keep_alive=False 时才尝试退出。

        实测 Quit 在本机可能长时间不返回，所以退出只做 best-effort，
        并且先把已打开文档关掉，避免弹出保存提示把进程挂死。
        """
        if self._keep_alive:
            return
        try:
            while self.app.Documents.Count > 0:
                self.app.Documents.Item(0).Close(False)
        except Exception:
            pass
        try:
            self.app.Quit()
        except Exception:
            pass

    def __enter__(self) -> "CadSession":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()