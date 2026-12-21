# drawing-review-pdf

施工图 PDF 校核与签字位插件（Reactor 插件，独立于 ExcelToDwg）。

把原来「PDF 签字比对工具 v2.1」的业务规则重写成可编排的 Python 内核，并做成插件：



* **认图幅**：按「基本幅面 + 加长档位 + 出图边距」反推，支持 `A0+1/4` 这类加长图、横竖放置，以及 ±0.5mm 的 PDF 取整误差。

* **叠签字位**：在图签区画绿色签字框，排六个签名位（设计者 / 校对者 / 审核者 / 审定者 / 设总 / 审批者），几何按图幅框右下角定位。

* **出结果**：`对比结果.xlsx`（主表 + 汇总页）、`签字PDF/*_signed.pdf`、`run.json` 审计清单，源 PDF 不改写。

* **可换项目**：列名、文件名拼装、图幅表、签字框坐标全部在 `profiles/<项目>.json`，换项目只换 profile；换图签模板可用 `calibrate` 从样张反推。

## 0.2 新增



* 文件名匹配做了 NFKC 归一与四级打分（精确名 > 主干名 > 图号边界 > 图号子串），全角括号、空格、大小写、`-001` vs `-0010` 都能处理；匹配方式写进报告。

* 逐行校验必填字段、外部编码 19 位长度、数字格式丢精度、图号空白；坏行不会拖垮整批。

* 已签 PDF 自动识别并跳过（`--force-stamp` 可覆盖），输出目录里的 `*_signed.pdf` 不会被当输入重复扫。

* 签字 PDF 原子写（临时文件 + `os.replace`），中途失败不留半成品。

* `pymupdf` / `fitz` 双导入兜底，老版本 PyMuPDF 也能跑。

* 报告增加宽差 / 高差、匹配方式、建议、输出文件、备注，带筛选、冻结和汇总页。

* 语义化退出码：`0` 全部通过，`1` 有差异 / 告警，`2` 执行失败；`--exit-zero` 可兼容旧脚本。

* 新增 `doctor` 体检和 `calibrate` 自动校准命令。

## 目录



```
drawing-review-pdf/
├── .zcode-plugin/plugin.json       # 插件清单（skills 指向 skills/）
├── selfcheck.json                  # 自检中心统一清单（表单/能力/状态；annotatedPdf=false）
├── selfcheck/entry.py              # 自检统一协议入口（--input/--out/--json）
├── skills/drawing-review/SKILL.md  # Agent 触发与用法
├── scripts/
│   ├── drawing_review.py           # CLI 入口
│   └── drw/                        # 内核：profile / excel_io / textutil / sheet_size / stamp / report / pipeline / doctor / calibrate / cli
├── profiles/cnpe-5ne.json          # 恰希玛 5NE 图册规则（案例校准）
├── tests/
│   ├── fixtures/案例清单-5NE.csv    # 重建的 10 行清单（原清单已丢失）
│   ├── fixtures/案例清单-5NE.xlsx
│   ├── make_fixture.py
│   ├── check_case.py               # 13 份案例回归
│   ├── test_units.py               # 单元与边界测试（17 项）
│   └── expected.json
├── requirements.txt
└── README.md
```

## 安装

源码目录：`plugins\drawing-review-pdf`。本地市场清单：`plugins\marketplace.json`。



1. 插件市场 → 添加 → 添加插件市场，填 `plugins`（市场根目录，不是插件子目录）。

2. 安装 `drawing-review-pdf` 后，新任务里用「技能：drawing-review」触发，或直接跑 CLI。

## 用法



以下命令在 Reactor 仓库根目录执行。

```
python plugins\drawing-review-pdf\scripts\drawing_review.py run `
  --excel "图纸清单.xlsx" `
  --pdf-dir "图纸PDF" `
  --out "校核输出" `
  --profile plugins\drawing-review-pdf\profiles\cnpe-5ne.json `
  --json
```



* `--dry-run`：只跑流程，不写报告、不盖章。

* `--no-stamp`：只比对不盖章。

* `--force-stamp`：源 PDF 已带签字框时也重盖。

* `--exit-zero`：有差异也返回 0，兼容旧脚本。

只认尺寸：`detect --pdf-dir "图纸PDF" --json --page all`（`all` 逐页检查）。

体检：`doctor --profile ... --excel ... --pdf-dir ...`，检查列名、重复图号、缺 PDF、签字框越界、字体与未识别图幅。

自动校准：拿一份已盖章的 PDF 当参照，反推签字框和六个签名位坐标。



```
python plugins\drawing-review-pdf\scripts\drawing_review.py calibrate `
  --reference "已签参照.pdf" `
  --profile plugins\drawing-review-pdf\profiles\cnpe-5ne.json `
  --out "profiles\新项目.json" `
  --json
```

## 输出



* `对比结果.xlsx`：主表列依次为源外部编码、源图号、源图幅、PDF 图幅、PDF 文件名、图幅是否一致、宽差 (mm)、高差 (mm)、匹配方式、建议、输出文件、备注；第二页为汇总。

* `签字PDF/<原名>_signed.pdf`：原 PDF 上叠加绿色签字框。

* `run.json`：输入清单 / PDF 目录、profile 哈希、清单哈希、插件与 PyMuPDF 版本、统计结果，便于审计和 Agent 读取。

## 判定



* `✓` 一致；`✗` 不一致；`缺失` 没找到 PDF；`未识别` 尺寸不在图幅表与边距区间内；`读取失败` 加密 / 损坏；`源图幅缺失` 清单该列为空。

* 宽差 / 高差按 “裁切尺寸” 计算，即 PDF 页面尺寸减去两侧出图边距，避免把 15mm 白边算成图幅差。

## 案例验收（13 份真实 PDF）

清单 10 张施工图（FM/TM/SM 三份附属页不在清单内，与原工具行为一致）：



* 找到 PDF 10 / 缺失 0 / 读取失败 0 / 未识别 0 / 清单告警 0；

* 图幅一致 5、不一致 5（001 源 A1→PDF A0；002/004/008 源 A0→PDF A0+1/4；**005 源 A0→PDF A1**）；

* 生成签字 PDF 10 份。

原工具按固定尺寸表硬匹配，005 的 A1 漏判、也不出签字；本插件按边距反推，能认出 A1 并补签字。签字框几何与原件对齐（绿色框 `[2860,2041,3370,2415]`、六个签名位坐标偏差 ≤0.2mm、短标签按列居中）；原工具在框左上角写的 “Excel” 角标本插件不复制。

`calibrate` 用原工具已签的 003 反推，得到的 box / 标签位置与原 profile 偏差 ≤0.1mm。

## 测试



```
python -m unittest discover -s plugins\drawing-review-pdf\tests -p "test_*.py" -v
python plugins\drawing-review-pdf\tests\check_case.py
```

单元测试覆盖：全半角归一、`-001`/`-0010` 边界、图幅加长与 ±0.1mm 误差、数字编码告警、报告列、加密 PDF、多页 PDF、已签幂等、`_signed`/ 输出目录排除。

## 内网依赖

`pymupdf`、`openpyxl` 不能在线安装时，随资源包或插件目录下发 wheel；也可复用已打包的运行时的 Python。缺包时 CLI 会以可读错误退出。

## 边界



* 不读 DWG、不驱动 AutoCAD；那是另一个插件（Excel→DWG）的事。

* `run` 只校核每份 PDF 的首页；多页图册需要按页拆分或等 `--page all` 的逐页校核版本。`detect` 已支持逐页。

* 签字框是空白签字位，不填姓名、不生成签名或印章。

* PDF 属 CNPE 产权：默认本地处理，输出目录由使用者控制，插件不上传任何文件。