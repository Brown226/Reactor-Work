---
name: excel-to-word
description: 按 Excel 清单逐行批量生成带模板的 Word 文档（docx）：替换正文/页眉页脚/文本框中的 {{字段名}} 占位符、直接修改 OLE 内嵌 Excel 的占位符（保持 OLE 尺寸/位置/格式不变），自动拆分外部编码 T1~T19，支持自定义文件名、冲突策略、报告与标准模板导出。用户说“Excel 生成 Word”“按模板批量生成 Word”“批量替换占位符”“生成带 OLE 表格的 Word”时使用。不处理 Excel 转 DWG、PDF 签字比对。
---

# Excel 逐行批量生成带模板 OLE 内嵌 Word

把源程序 `ExcelToWord` 拆解为 Python 插件：读取 Excel 表头与数据行，每行基于一个 `.docx` 模板生成独立 Word 文档，不改原模板，不删除/重建 OLE 对象。

## 插件根目录与运行方式

插件根目录 `<root>` 按顺序取：环境变量 `ZCODE_PLUGIN_ROOT` → 本技能目录向上两级（`skills/excel-to-word` 的上级）→ 源码目录 `plugins\excel-to-word`。取第一个包含 `scripts/excel_to_word.py` 的目录。

```powershell
python "<root>/scripts/excel_to_word.py" run `
  --excel "清单.xlsx" `
  --template "模板.docx" `
  --out "输出目录" `
  --json
```

## 子命令

- `doctor [--excel 清单.xlsx] [--template 模板.docx]`：检查依赖、Excel 可读性、docx 模板是否合法并列出模板中的 `{{占位符}}`。
- `read --excel <xlsx> [--sheet 工作表] [--rows 2,3-5] [--limit N]`：预览表头与数据行（含 `外部编码` 自动拆分的 `T1~T19` 虚拟字段）。
- `run --excel ... --template ... [--out ...] [--profile ...] [--sheet ...] [--rows 2,3-5] [--conflict overwrite|skip] [--refresh-ole]`：按模板批量生成 docx，输出 `生成报告.xlsx`、`生成摘要.json`。
- `template --out 标准清单模板.xlsx`：导出标准 Excel 清单模板（13 个基础列，文本格式、冻结首行；`T1~T19` 在运行时自动拆分）。

## 输入与规则

- **Excel**：默认第 1 行为表头，第 2 行起为数据；空行默认跳过；`外部编码` 按位拆分为 `T1`~`T19`（默认 19 位）。可用 `--sheet` 指定工作表，默认第一个。
- **Word 模板 (.docx)**：正文、文本框、表格、页眉、页脚、脚注/尾注中的 `{{字段名}}` 会被替换为当前行对应字段值；字段名大小写不敏感；未知占位符保持原样。支持占位符被 Word 拆分到多个 run 的情况。
- **OLE 内嵌 Excel**：模板 `word/embeddings/*.xlsx` 内部 `sharedStrings.xml` 与 worksheet `inlineStr` 中的 `{{字段名}}` 被直接替换；OLE 对象本身（尺寸、位置、ProgID、缓存文件结构）不动。
- **文件名**：默认格式 `{外部编码}{版本}{图纸状态}{ } ({内部编码})`（对齐源程序 `App.config`），支持 `{字段名}` 占位；非法文件名字符替换为 `_`；可通过 profile 的 `output.filename_format` / `filename_field` 调整。
- **文件冲突**：默认 `overwrite`；`--conflict skip` 跳过已存在文件并计数。
- **行筛选**：`--rows` 使用 Excel 实际行号（表头为第 1 行，数据从第 2 行开始），支持 `2,3,5-8`。
- **英文专业**：若行内有 `英文专业` 字段则使用；否则 `专业=仪控` 时自动补 `I&C`（与源程序兼容）。

## 输出

- `<out>/*.docx`：逐行生成的 Word 文档（模板不被修改）。
- `<out>/生成报告.xlsx`：逐行结果（行号、文件名、状态、耗时、说明、嵌入 Excel 替换统计）。
- `<out>/生成摘要.json`：结构化摘要（总行数、成功/失败/跳过、记录、报告路径），供 Agent/自动化读取。

## 退出码与错误码

- `0`：全部成功（跳过按策略不算失败）。
- `1`：存在失败行。
- `2`：环境/参数/模板错误，无法执行。
- 常见错误码：`EXCEL_MISSING`、`XLS_UNSUPPORTED`、`HEADER_MISSING`、`SHEET_NOT_FOUND`、`TEMPLATE_MISSING`、`TEMPLATE_UNSUPPORTED`、`TEMPLATE_INVALID`、`DEP_MISSING`、`PROFILE_MISSING`。

## 依赖与运行环境

- Python 3.10+，主流程仅依赖 `openpyxl`（读 Excel、写报告）与标准库（`zipfile`、`xml.etree.ElementTree`、`re`）；**不需要安装 Microsoft Office**。
- 可选：`--refresh-ole` 用本机 Word COM（`pywin32` + Word）打开生成后的文档刷新域并保存；没有 pywin32/Word 时记录提示但不影响生成文件。
- 说明：OLE 对象缓存预览图（EMF）不会主动激活重绘；在 Word 中双击/打开 OLE 对象后 Word 会按内嵌数据刷新预览。直接替换 XML 能保证表格数据正确且格式/尺寸保持模板原样。

## 必须守住的边界

- 只处理 `.docx` 和 `.xlsx`；不处理 `.doc`/`.xls` 旧格式。
- 不修改原 Word 模板；输出到指定目录或清单同目录 `生成Word`。
- 不删除或重建模板里的 OLE 对象，不改 OLE 的尺寸、位置、ProgID、关系文件；只改内部 xlsx 的占位符文本。
- 不处理 Excel 转 DWG、PDF 签字比对；不替代人工校审；不把文档上传外部服务。
- 生成的 docx 若含 Office 特有复杂域/图表，先在 Word 中打开核对；PowerPoint/图片等其它对象不处理。