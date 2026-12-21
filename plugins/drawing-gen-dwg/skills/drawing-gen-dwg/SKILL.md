---
name: drawing-gen-dwg
description: 按 Excel 图纸清单批量生成 DWG 施工图（填充图签属性、外部编码 T1~T19 拆位、版本累加、专业判定、按图幅/方向选模板，输出图纸、图纸目录 Excel、生成报告）。用户说“把清单生成 DWG”“Excel 出图”“批量填图签”“生成施工图”“生成图纸目录”时使用。需要本机 Windows + AutoCAD；不处理 PDF 签字比对、Word 生成，也不替代人工校审。
---

# Excel 清单批量生成 DWG 施工图

这个插件把源程序 `ExcelToDwg` 的业务规则（图签属性填充、外部编码拆位、版本累加、专业判定、图名换行、按图幅/方向选模板、目录 Excel）重写成可编排的 Python 插件，通过本机 AutoCAD COM 串行出图。

## 插件根目录与运行方式

插件根目录 `<root>` 按顺序取：环境变量 `ZCODE_PLUGIN_ROOT` → 本技能文件所在目录向上两级（`skills/drawing-gen-dwg` 的上级）→ 源码目录 `plugins\drawing-gen-dwg`。三者取第一个存在且包含 `scripts/drawing_gen.py` 的目录。

以下命令在任意目录执行均可（把 `<root>` 替换为实际路径）：

```powershell
python "<root>/scripts/drawing_gen.py" run `
  --excel "图纸清单.xlsx" `
  --templates "DWG模板目录" `
  --profile "<root>/profiles/cnpe-c5.json" `
  --out "输出目录" `
  --json
```

## 子命令

- `doctor`：检查 Python 依赖（openpyxl、win32com）、模板目录是否存在。缺少依赖会以可读错误返回。
- `scan --templates <目录> [--profile ...] [--block 标题栏] [--refresh]`：通过 AutoCAD COM 扫描 DWG 模板目录，返回每个模板的图签块与属性列表，并写入本机缓存。
- `plan --excel ... --templates ... --profile ... --out ... [--rows 2,3-5] [--overwrite]`：**不启动 AutoCAD**，读取 Excel、模板索引并输出生成计划、预检错误/警告（模板缺失、块缺失、重名、外部编码超长等）。
- `run --excel ... --templates ... --profile ... --out ... [--rows ...] [--overwrite] [--refresh-templates]`：正式出图；一个 AutoCAD COM 会话内串行处理多张图纸，输出 DWG、`生成报告.xlsx`、`生成摘要.json`、`生成明细.jsonl`。
- `tm --excel ... --templates ... --profile ... [--out 目录.xlsx] [--bilingual]`：按清单中的 `-TM` 目录图行和 `目录模板.xlsx` / `1818目录模板.xlsx` 生成图纸目录 Excel。
- `template --out 标准清单模板.xlsx [--empty]`：导出标准清单 Excel 模板。

## 输入与规则

- **Excel 清单**：第 1 行表头，第 2 行起为数据；必需列：`工程号、外部编码、版本、图纸状态、图号、图幅`；可选列：`子项号、子项名称、子项名称英文、图名、英文图名、比例、张数、图纸方向`。列名别名可在 profile 的 `excel.columns` 配置。
- **DWG 模板目录**：模板文件名规则 `{工程号}_{图幅}{方向}.dwg`；`图纸方向=H` 时使用 `_H` 后缀（如 `1916_A0_H.dwg`），`图幅` 中的 `/` 会替换为 `_`（如 `A0+1/4` → `A0+1_4`）。
- **profile**：`profiles/cnpe-c5.json` 承载图签块名（默认 `标题栏`）、属性映射、外部编码拆位宽度（19 位，T1~T19）、版本累加（A/B/C…）、专业判定（YKS→仪控/I&C、DQS→电气/Electric、JLS→辐射监测/Rad.monitoring）、图名换行宽度、输出命名模板与冲突策略。换项目只换 profile。
- **张数**：`张数>1` 时同一行按张拆成多个任务，文件名追加 `{index}@{total}`；属性写入 `共几张/第几张`。
- **目录行**：图号以 `-TM` 结尾且模板目录没有对应 DWG 模板时，`plan`/`run` 会跳过 DWG 出图并记 `TM_ROW_SKIPPED` 警告；目录 Excel 用 `tm` 子命令生成。
- **外部编码**：按字符依次写入模板的 `T1`~`T19`；超过 19 位会警告并截断。
- **图名/英文图名**：按 profile 的 `text.wrap` 字符数换行（默认 32/50，优先空格断开，找不到空格硬切，`\P` 多行分隔符）。

## 输出

- `<out>/*.dwg`：按清单生成（或跳过已存在）的图纸。
- `<out>/生成报告.xlsx`：逐行结果（成功/失败/跳过、耗时、说明）+ 运行摘要。
- `<out>/生成摘要.json`：结构化运行摘要、计划、失败明细，供 Agent / 自动化读取。
- `<out>/生成明细.jsonl`：逐条出图记录（成功/失败、耗时、错误码）。
- `tm` 输出：图纸目录 Excel（含模板行标记）。
- **注意**：修改的是图纸模板副本，源模板目录不被改写；AutoCAD 窗口可能保持热实例复用，运行期间不要手动操作同一 AutoCAD 实例。

## 退出码与错误码

- `0`：至少有一个任务尝试执行且全部成功（`tm/template/plan/scan` 正常完成也返回 0）。
- `1`：存在出图失败（`run` 部分失败）或业务失败。
- `2`：预检阶段无法继续（例如没有可用任务且存在预检错误）或参数/环境错误。
- 常见错误码：`DEP_MISSING`、`CAD_START_TIMEOUT`、`CAD_ERROR`、`TEMPLATE_DIR_MISSING`、`TEMPLATE_EMPTY`、`TEMPLATE_MISSING`、`TEMPLATE_UNREADABLE`、`BLOCK_MISSING`、`BLOCK_NOT_FOUND`、`COLUMN_MISSING`、`EXCEL_MISSING`、`XLS_UNSUPPORTED`、`OUTPUT_DUP`、`TM_ROW_MISSING`。

## 环境与依赖

- Windows + 已安装 AutoCAD（测试环境 AutoCAD 2019；通过 `pywin32` 连接 `AutoCAD.Application` COM）。
- Python 3.10+，依赖 `openpyxl`、`pywin32`（Reactor 自带 Python 运行时通常已包含；离线环境随插件下发 wheel）。
- 首次扫描模板或冷启动 AutoCAD 可能需要几十秒到数分钟；模板扫描结果缓存在 `%LOCALAPPDATA%\dgen\cache`，`--refresh-templates` 或 `scan --refresh` 可强制重扫。
- 部分加长幅面模板用 `accoreconsole` 会卡死，本插件统一走 COM，不使用 accoreconsole。

## 必须守住的边界

- 只做“清单 → DWG 图签/图框填充”和目录 Excel；不修改源 Excel、不修改模板文件、不上传图纸到外部服务。
- 不替代人工校审；生成结果需由设计/校核人员复核（尤其是首次使用新模板或 profile 时）。
- 不处理 `.xls` 旧格式（先另存为 `.xlsx`）。
- 不把 `-TM` 目录行误报为缺模板错误；它由 `tm` 子命令生成目录 Excel。
- `run` 依赖 AutoCAD COM，若未安装或无法启动不能假装成功；应返回 `CAD_*` 错误码并保留日志。