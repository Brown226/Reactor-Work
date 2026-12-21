# excel-to-word

Excel 清单逐行批量生成带模板 OLE 内嵌 Word（Reactor 插件）。把源程序 `软件/ExcelToWord` 拆解为 Python 原生插件实现。

## 能力

- **Excel 每行 → 一个 Word 文档**：第 1 行表头，第 2 行起为数据；空行跳过；`外部编码` 自动拆分为 `T1~T19` 虚拟字段。
- **全局占位符替换**：`{{字段名}}` 支持正文、文本框、表格、页眉、页脚、脚注/尾注；字段名大小写不敏感；支持 Word 把占位符拆分到多个 run 的情况（保留未命中 run 的格式）。
- **OLE 内嵌 Excel 原样保留**：不删除/不重建 OLE 对象，只直接重写 `word/embeddings/*.xlsx` 内部的 `sharedStrings.xml` / worksheet `inlineStr` 中的 `{{字段名}}`；OLE 的尺寸、位置、ProgID、关系不变。
- **文件命名**：默认 `{外部编码}{版本}{图纸状态} ({内部编码})`，支持 `{字段名}` 格式模板；非法字符替换为 `_`，文件名长度限制 150。
- **冲突策略**：`overwrite`（默认）/ `skip`。
- **行选择**：`--rows 2,3,5-8`（Excel 实际行号）。
- **辅助命令**：`doctor` 体检模板占位符、`read` 预览数据与拆位、`template` 导出标准清单模板。
- **报告与摘要**：生成 `生成报告.xlsx` 与 `生成摘要.json`。

## 目录

```
excel-to-word/
├── .zcode-plugin/plugin.json       # Reactor 插件清单
├── selfcheck.json                  # 自检中心统一清单（trial；refreshOle 可选）
├── selfcheck/entry.py              # 自检统一协议入口（--input/--out/--json）
├── skills/excel-to-word/SKILL.md   # Agent 触发与用法
├── scripts/
│   ├── excel_to_word.py            # CLI 入口
│   └── eword/                      # 内核：profile/excel_io/naming/docx_io/ole_refresh/runner/report/cli
├── profiles/default.json           # 默认配置（对齐源程序 App.config）
├── tests/                          # make_fixture.py + 单元测试
├── requirements.txt
└── README.md
```

## 安装（Reactor 本地插件市场）

本地市场清单在 `plugins\marketplace.json`。在 Reactor 桌面端「插件市场 → 添加 → 添加插件市场 → 本地目录」选择

```
plugins
```

安装后新会话可用技能 `excel-to-word` 触发，或直接运行 CLI。

## 环境要求

- Python 3.10+，依赖 `openpyxl`（Reactor 自带 Python 运行时 `E:\reactor-py\overlay\Scripts\python.exe` 已具备）
- 主流程**不要求 Microsoft Office**（不需要 Excel/Word COM）；`--refresh-ole` 为可选能力，需要本机 Word + pywin32

## 用法

```powershell
# 1. 体检（检查 Excel 与模板，列出模板里的占位符）
python scripts\excel_to_word.py doctor --excel 清单.xlsx --template 模板.docx

# 2. 预览清单（含 T1~T19 拆分）
python scripts\excel_to_word.py read --excel 清单.xlsx --limit 5

# 3. 批量生成
python scripts\excel_to_word.py run --excel 清单.xlsx --template 模板.docx --out 输出目录 --json

# 4. 只生成指定行；冲突跳过
python scripts\excel_to_word.py run --excel 清单.xlsx --template 模板.docx --out 输出目录 --rows 2,3-5 --conflict skip --json

# 5. 导出标准 Excel 模板
python scripts\excel_to_word.py template --out 标准清单模板.xlsx
```

## 模板与占位符说明

- 模板占位符写法：`{{字段名}}`，字段名对应 Excel 表头（大小写不敏感），例如 `{{外部编码}}`、`{{图号}}`、`{{图名}}`、`{{版本}}`、`{{图纸状态}}`、`{{T1}}`…`{{T19}}`、`{{专业}}`、`{{英文专业}}`。
- 正文中被 Word 拆成多个 run 的 `{{图号}}` 也能替换：替换值落在占位符起始 run，其余 run 删除占位符字符，不影响同段其他文本格式。
- 嵌入 Excel 中的占位符会被替换；OLE 对象保持原位置和原尺寸，不重建。
- 如模板是 Microsoft Word 的 `.docx`，建议先复制模板做备份；插件不会修改原模板。

## 本机测试与验收记录（2026-12-21）

- 单元测试 8 项全部通过：

```powershell
cd plugins\excel-to-word
& 'E:\reactor-py\overlay\Scripts\python.exe' -m unittest discover -s tests -p "test_*.py" -v
```

覆盖：读取/空行跳过/T1~T19 拆分、英文专业推断、文件命名与非法字符、跨 run 占位符替换、正文/表格/页眉/页脚替换、嵌入 xlsx（inlineStr）替换、原模板哈希不变、`--rows` 与 `--conflict skip`、模板导出、占位符扫描。

- CLI 端到端（样例 3 行）：成功 3，失败 0，跳过 0；生成 3 个 docx + `生成报告.xlsx` + `生成摘要.json`；用 python-docx 重新打开生成的 docx 可读到替换后的正文/表格文本。

## 边界与已知限制

- 仅支持 `.docx` 模板与 `.xlsx` 清单；`.doc`/`.xls` 请先转换。
- 不处理 Word 域代码内部结果、图表数据、批注/修订中的占位符；正文/文本框/表格/页眉页脚/脚注/尾注/批注 XML 中的普通文本会处理。
- OLE 对象预览缓存图（EMF）不主动激活重绘；Word 打开/双击 OLE 时会按内嵌 xlsx 刷新预览。`--refresh-ole` 仅尝试用 Word COM 更新域并保存，不保证所有 Office 版本都刷新 OLE 缓存。
- 不处理 Excel 转 DWG、PDF 签字比对。
- 不替代人工校审；批量生成后请抽查生成文档。
- 文件名冲突 `overwrite` 会直接覆盖同名文件，请确认输出目录后再执行。