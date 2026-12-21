# 自检工具配套插件

本目录是 `自检工具统一管理平台` 从源程序/源文件拆解出的 Reactor 插件集合，供 Reactor 桌面端「插件市场 → 本地目录」统一安装。

```
插件/
├── marketplace.json          # Reactor 本地插件市场清单
├── drawing-review-pdf/       # 源：PDF签字比对工具v2.1.exe（已验收）
├── drawing-gen-dwg/          # 源：软件/ExcelToDwg（收尾中 · 试运行）
├── excel-to-word/            # 源：软件/ExcelToWord（新拆解，试运行）
└── README.md
```

## 插件一览

| 插件 | 显示名 | 版本 | 状态 | Agent 技能 | 自检协议入口 |
|---|---|---|---|---|---|
| `drawing-review-pdf` | PDF 签字比对 | 0.2.0 | 已验收（enabled） | `drawing-review` | `selfcheck/entry.py` |
| `drawing-gen-dwg` | Excel 清单转 CAD 图 | 0.1.0 | 收尾中 · 试运行（trial） | `drawing-gen-dwg` | `selfcheck/entry.py` |
| `excel-to-word` | Excel 清单生成 Word | 0.1.0 | 试运行（trial） | `excel-to-word` | `selfcheck/entry.py` |

每个插件包含：

- `.zcode-plugin/plugin.json`：Reactor 插件清单（Reactor 识别插件身份）
- `skills/<技能名>/SKILL.md`：Agent 触发与用法
- `selfcheck.json`：自检统一协议清单（表单 schema、模板、能力开关、运行环境）
- `selfcheck/entry.py`：自检统一协议入口（`--input input.json --out runDir --json`，输出 `events.jsonl` + `result.json`）
- `scripts/`：业务内核与 CLI
- `profiles/`：项目规则/profile
- `tests/`：样例与测试
- `README.md`：安装、用法、验收记录、边界

## 统一的调用方式（Agent / 自检中心共用）

每个插件内核 CLI 对 Agent 开放；自检中心通过 `selfcheck/entry.py` 走标准协议，最终调用同一内核，避免“界面一套、Agent 一套”。

```powershell
# PDF 签字比对（用 Reactor 自带 Python）
python plugins\drawing-review-pdf\scripts\drawing_review.py run --excel 清单.xlsx --pdf-dir PDF目录 --out 输出 --profile plugins\drawing-review-pdf\profiles\cnpe-5ne.json --json

# Excel 清单转 CAD 图（需 Windows + AutoCAD COM）
python plugins\drawing-gen-dwg\scripts\drawing_gen.py run --excel 清单.xlsx --templates 模板目录 --profile plugins\drawing-gen-dwg\profiles\cnpe-c5.json --out 输出 --json

# Excel 清单生成 Word（不依赖 Office；--refresh-ole 可选）
python plugins\excel-to-word\scripts\excel_to_word.py run --excel 清单.xlsx --template 模板.docx --out 输出 --json
```

本机建议使用 Reactor 自带 Python 运行时（含 openpyxl、pywin32、pymupdf、python-docx）：

```powershell
& 'E:\reactor-py\overlay\Scripts\python.exe' ...
```

## 各插件真实验收记录（2026-12-21）

### drawing-review-pdf（已验收）

- 13 份真实 PDF 案例全部跑通：10 份清单匹配、5 份图幅差异自动标出、10 份签字 PDF 生成、17 项单元测试通过。
- `selfcheck/entry.py` 已用真实案例验证：输出 `status=succeeded`、`issueCount=5`、`headline=10 份清单匹配 · 5 份图幅差异 · 10 份签字 PDF`，产出 `对比结果.xlsx`、`签字PDF/`（10 份）、`run.json` 三个 artifact。
- 当前**没有**红框问题标注能力；`selfcheck.json` 中 `capabilities.annotatedPdf=false`（前端会禁用“生成问题标注 PDF”并标“规划中”）。

### drawing-gen-dwg（收尾中 · 试运行）

- 环境：AutoCAD 2019 + Reactor Python 3.12.16；模板目录 38 份 DWG 模板全部通过 COM 扫描，无缺块/无错误。
- 11 行样例清单（含 1 行 `-TM` 目录行）：`plan` 识别 10 张图纸，预检错误 0，警告 1（`TM_ROW_SKIPPED`）；`run` **成功 10，失败 0，耗时 75.1s**；生成 10 份 DWG + 报告 + 摘要 + 明细；读取生成 DWG 属性确认 `T1~T19/A/B/专业/专业英文/共几张/第几张` 写入正确。
- `tm` 目录 Excel（11 行）、`template` 标准模板（14 列）均已跑通。
- 修复：`IsMTextAttribute` 属性写入异常；`plan` 误报模板缺属性；`-TM` 行误报 `TEMPLATE_MISSING`；`tm/template` 缺 `--json`。
- 仍为试运行：真实 CAD 端到端验收已在本机跑通 10 张，但还未经过更多项目/模板/人员复核；`selfcheck.json` 中 `verified=false`，状态保持 `trial`，界面应显示“试运行/收尾中·试运行”，生成结果需人工复核。

### excel-to-word（新拆解，试运行）

- 源：`软件/ExcelToWord`（C# WinForm + Office COM/OLE）；Python 插件用 ZIP+XML 直接替换正文/文本框/表格/页眉/页脚/脚注/尾注与嵌入 xlsx 中的 `{{字段名}}`，**OLE 对象不删除不重建**。
- 单元测试 8 项通过；样例 3 行生成 3 份 docx 成功，生成报告与摘要正常；用 python-docx 重新打开生成的 docx 可读到替换后的正文和表格。
- 相对源程序的差异/边界：
  - 主流程不再依赖 Office COM，纯 XML 替换；`--refresh-ole` 可选调用本机 Word 更新域。
  - OLE 预览缓存（EMF）不主动激活重绘，Word 打开/双击 OLE 时会刷新预览；源程序通过 Word 激活逐个刷新缓存，这一步在插件里降级为可选。
  - 源程序单条测试/界面勾选等功能通过 CLI `--rows` 与 `--conflict` 覆盖；不提供 WinForm 界面。
- 仅用合成样例验证，尚未拿到真实项目 Word 模板做验收，状态先设为 `trial`（试运行）。

## 自检统一协议说明（摘要）

- 详细字段见 `docs/05-接口与数据契约.md`。
- `input.json` 由 runner 生成；`selfcheck/entry.py` 读取后调用内核 CLI，向 `events.jsonl` 追加进度事件，并向 `result.json` 写标准结果（`schemaVersion=selfcheck-result-v1`）。
- 所有原文件默认只在本机处理；事件/结果中的本地路径不会同步到服务端（`docs` 已约定同步白名单）。
- 能力真假以各插件 `selfcheck.json` 的 `capabilities` 为准，不以前端写死或演示图为准。

## 安装到 Reactor

在 Reactor 桌面端「插件市场 → 添加 → 添加插件市场 → 本地目录」选择本目录：

```
plugins
```

`marketplace.json` 会列出三个插件（`drawing-review-pdf`、`drawing-gen-dwg`、`excel-to-word`）。

## 测试命令

```powershell
# ExcelToDwg 单元测试（无需 AutoCAD）
cd plugins\drawing-gen-dwg
& 'E:\reactor-py\overlay\Scripts\python.exe' -m unittest discover -s tests -p "test_*.py" -v

# ExcelToWord 单元测试（无需 Office）
cd plugins\excel-to-word
& 'E:\reactor-py\overlay\Scripts\python.exe' -m unittest discover -s tests -p "test_*.py" -v

# PDF 现有测试
cd plugins\drawing-review-pdf
& 'E:\reactor-py\overlay\Scripts\python.exe' -m unittest discover -s tests -p "test_*.py" -v
```