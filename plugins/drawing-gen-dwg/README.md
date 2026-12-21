# drawing-gen-dwg

Excel 清单批量生成 DWG 施工图（Reactor 插件）。把源程序 `软件/ExcelToDwg` 的规则拆解为 Python 插件内核，通过本机 AutoCAD COM 串行出图。

## 能力

- **图签属性填充**：按模板目录自动发现图签块（默认 `标题栏`）和属性；替换 `工程号、子项号、子项名称、子项名称英文、图号、图名、英文图名、图幅、比例` 等属性。
- **外部编码拆位**：`外部编码` 按字符依次写入 `T1~T19`（默认 19 位，超长警告并截断）。
- **版本累加**：`版本=A` 时填 `A`；`版本=B` 时填 `A、B`；依此类推（模板 `A/B/C` 等属性）。
- **专业判定**：图号含 `YKS→仪控/I&C`、`DQS→电气/Electric`、`JLS→辐射监测/Rad.monitoring`（可在 profile 扩展规则）。
- **图名换行**：按字符数换行（默认中文 32、英文 50，优先空格处断行，`\P` 多行分隔）。
- **模板选择**：`{工程号}_{图幅}{方向}.dwg`；`图纸方向=H` 使用 `_H` 后缀，图幅 `/` 替换为 `_`。
- **多张拆分**：`张数>1` 按张生成多个 DWG，文件名追加 `{index}@{total}`，写入 `共几张/第几张`。
- **目录 Excel**：`tm` 子命令按 `-TM` 行与 `目录模板.xlsx`/`1818目录模板.xlsx` 生成图纸目录。
- **体检/预检**：`doctor` 查环境，`scan` 扫模板属性，`plan` 不启动 CAD 先算计划，`run` 出图，`template` 导出标准清单模板。
- **无界面 COM**：一个 AutoCAD COM 会话内串行处理多张图纸，避免 `accoreconsole` 对部分加长幅面模板卡死。

## 目录

```
drawing-gen-dwg/
├── .zcode-plugin/plugin.json       # Reactor 插件清单
├── selfcheck.json                  # 自检中心统一清单（trial；generatePdfPreview=false）
├── selfcheck/entry.py              # 自检统一协议入口（doctor → run → result.json）
├── skills/drawing-gen-dwg/SKILL.md # Agent 触发与用法
├── scripts/
│   ├── drawing_gen.py              # CLI 入口
│   └── dgen/                       # 内核：profile/excel_io/attrs/plan/templates/cad/runner/report/tm/cli
├── profiles/cnpe-c5.json           # 中核 C5 系列出图规则（换项目只换 profile）
├── tests/                          # 样例清单、测试
├── requirements.txt
└── README.md
```

## 安装（Reactor 本地插件市场）

本地市场清单在 `plugins\marketplace.json`。在 Reactor 桌面端「插件市场 → 添加 → 添加插件市场 → 本地目录」选择

```
plugins
```

安装后新会话可用技能 `drawing-gen-dwg` 触发，或直接运行 CLI。

## 环境要求

- Windows + 已安装 AutoCAD（测试环境 AutoCAD 2019，COM ProgID `AutoCAD.Application`）
- Python 3.10+；依赖 `openpyxl`、`pywin32`
- 模板目录中放 DWG 模板（示例：`E:\工作\自检工具统一管理平台\模板`）

Reactor 内置 Python 运行时（示例路径 `E:\reactor-py\overlay\Scripts\python.exe`）已带 `openpyxl`、`pywin32`、`fitz` 等依赖，可直接使用：

```powershell
& 'E:\reactor-py\overlay\Scripts\python.exe' "<root>\scripts\drawing_gen.py" doctor --profile "<root>\profiles\cnpe-c5.json" --templates "E:\工作\自检工具统一管理平台\模板"
```

## 用法

以下命令可在插件目录或任意目录执行，路径按实际替换：

```powershell
# 1. 环境体检
python scripts\drawing_gen.py doctor --profile profiles\cnpe-c5.json --templates "E:\工作\自检工具统一管理平台\模板"

# 2. 扫描模板（自动缓存到 %LOCALAPPDATA%\dgen\cache；--refresh 强制重扫）
python scripts\drawing_gen.py scan --templates "E:\工作\自检工具统一管理平台\模板" --profile profiles\cnpe-c5.json

# 3. 预检（不启动 AutoCAD，输出计划/警告/错误）
python scripts\drawing_gen.py plan --excel tests\fixtures\案例清单-5NE.xlsx --templates "E:\工作\自检工具统一管理平台\模板" --profile profiles\cnpe-c5.json --out out --json

# 4. 出图（首次冷启动 AutoCAD 可能几十秒；10 张约 75 秒）
python scripts\drawing_gen.py run --excel tests\fixtures\案例清单-5NE.xlsx --templates "E:\工作\自检工具统一管理平台\模板" --profile profiles\cnpe-c5.json --out out --json

# 5. 只跑某几行
python scripts\drawing_gen.py run --excel ... --rows 2 --overwrite --out out --json

# 6. 生成目录 Excel
python scripts\drawing_gen.py tm --excel tests\fixtures\案例清单-5NE.xlsx --templates "E:\工作\自检工具统一管理平台\模板" --profile profiles\cnpe-c5.json --out out\目录.xlsx --json

# 7. 导出标准清单模板
python scripts\drawing_gen.py template --out out\标准清单模板.xlsx --json
```

## 输出

- `<out>/*.dwg`：生成的图纸（已存在文件默认跳过，`--overwrite` 覆盖）
- `<out>/生成报告.xlsx`：逐行结果 + 运行摘要 + 预检问题
- `<out>/生成摘要.json`：结构化摘要（供 Agent/自动化读取）
- `<out>/生成明细.jsonl`：逐条出图记录
- `<out>/预检失败.json`：预检存在错误时输出
- `tm` 输出：`<out>目录.xlsx`（目录图行由模板行标记）

## 本机真实验收记录（2026-12-21）

环境：Windows + AutoCAD 2019 + Reactor Python 3.12.16（`E:\reactor-py\overlay\Scripts\python.exe`），模板目录 `E:\工作\自检工具统一管理平台\模板`（38 份 DWG 模板全部扫描成功，无缺块/无错误）。

1. `doctor`：openpyxl、win32com、模板目录三项通过。
2. `plan`（11 行清单，含 1 行 `-TM` 目录行）：识别 10 张图纸，预检错误 0，警告 1（`TM_ROW_SKIPPED`，目录行由 `tm` 处理），无无效的 `ATTR_NOT_IN_TEMPLATE` 误报。
3. `run`（10 张图纸）：**成功 10，失败 0，跳过 0，耗时 75.1s**；产出 10 份 DWG、`生成报告.xlsx`、`生成摘要.json`、`生成明细.jsonl`。
4. 读取生成后的 `PC5NE521101B25B43SDBCFC (18185NE5YKS01-001).dwg` 块属性验证：`图号/工程号/T1~T19/A-B/专业/专业英文/图幅/比例/共几张/第几张` 均已写入，`版本=B` 时 `A/B` 有值、`C` 为空。
5. `tm`：生成目录 Excel 成功（11 行，模板行标记在第 9 行）。
6. `template`：导出标准清单模板成功（14 列）。

> 验收过程中修复了 3 个问题：① `IsMTextAttribute` 属性在某些环境不可写导致 `UNEXPECTED` 异常（改为与源程序一致的 try/except 兜底，继续走 `TextString`）；② `plan` 把内部列/映射列误报为模板缺属性（已排除 `_row_no、外部编码、版本、图纸状态、图纸方向、张数`）；③ `-TM` 目录行缺 DWG 模板被误报为 `TEMPLATE_MISSING`（改为 `TM_ROW_SKIPPED` 警告，由 `tm` 子命令生成目录 Excel）；另补充 `tm`/`template` 子命令的 `--json` 参数。

## 边界与已知限制

- 仅支持 Windows + AutoCAD COM；没有 AutoCAD 时会返回 `CAD_*` 错误，不会假装成功。
- 不处理 `.xls`，请先另存为 `.xlsx`。
- 不替代人工校审；首次使用某项目 profile/模板时请先用 `plan` 或 `--rows 2` 单张试跑。
- 运行 `run` 期间不要手动操作同一个 AutoCAD 实例。
- 模板扫描会复用 AutoCAD 热实例；如 AutoCAD 状态异常，可手动关闭后重试。
- `--refresh-templates` 才会重新扫描所有模板；普通运行只扫描新模板/变更模板。

## 测试

```powershell
cd plugins\drawing-gen-dwg
& 'E:\reactor-py\overlay\Scripts\python.exe' -m unittest discover -s tests -p "test_*.py" -v
```

真实出图验收命令见上文本机验收记录；无 AutoCAD 环境可只跑 `unittest` 与 `plan`。