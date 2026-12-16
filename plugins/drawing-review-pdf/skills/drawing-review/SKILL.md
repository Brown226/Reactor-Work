---
name: drawing-review
description: 按图纸清单核对施工图 PDF 的图幅（含 A0+1/4 这类加长图），在图签区叠加签字位，输出对比结果 Excel 与签字 PDF；支持体检 profile/清单/PDF 目录，也能从已签样张反推签字框坐标。用户说“校一下图幅”“核对这批图出图尺寸”“补签字框/签字位”“图纸出版前检查”“体检一下这套清单”“校准签字框”时使用。不处理 DWG、AutoCAD 出图，也不做真实签名与盖章。
---

# 施工图 PDF 校核与签字位

这个插件做四件事：**认图幅、叠签字框、体检、校准**。图幅判定不写死尺寸，而是「基本幅面 + 加长档位 + 四周出图边距」反推，所以带 15–20mm 白边的 AutoCAD 出图也能认，A0 与 A0+1/4 能区分。

## 运行方式

插件根目录（下称 `<root>`）按这个顺序取：环境变量 `ZCODE_PLUGIN_ROOT`（Windows `$env:ZCODE_PLUGIN_ROOT`，bash `$ZCODE_PLUGIN_ROOT`）→ 本技能文件所在目录向上两级（`skills/drawing-review` 的上级）→ 源码调试时的 `plugins/drawing-review-pdf`。三者取第一个存在且包含 `scripts/drawing_review.py` 的。

```bash
python "<root>/scripts/drawing_review.py" run \
  --excel "图纸清单.xlsx" \
  --pdf-dir "PDF目录" \
  --out "输出目录" \
  --profile "<root>/profiles/cnpe-5ne.json" \
  --json
```

- `--json` 输出 JSON 摘要，除 `total/matched/missing/unknown_size/size_match/size_mismatch/stamped` 外，还有 `read_failed/blank_source/stamp_skipped/stamp_failed/issue_rows/clean` 和逐行 `results`（含 `match_mode/diff_w_mm/diff_h_mm/error/note`）。
- `--dry-run` 只跑流程；`--no-stamp` 只比对；`--force-stamp` 源 PDF 已带框时重盖；`--exit-zero` 兼容旧脚本。
- 退出码：`0` 全部通过，`1` 有图幅差异/缺失/未识别/清单告警，`2` 执行失败。Agent 应先看退出码，再把 `clean=false` 的行汇报给用户。
- 输出固定为 `<out>/对比结果.xlsx`（主表 + 汇总页）、`<out>/签字PDF/<原名>_signed.pdf`、`<out>/run.json`；源 PDF 不会被改写。

只认尺寸：`detect --pdf-dir "PDF目录" --page all --json`，列出每页图幅、边距、旋转与最近候选。

体检：`doctor --profile ... --excel ... --pdf-dir ...`。报告列名、重复图号、缺 PDF、签字框是否越界、字体是否可用、哪些 PDF 认不出，带建议；有 FAIL 时退出 1。

校准：`calibrate --reference "已签参照.pdf" --out "profiles/新项目.json" --json`。从已盖章 PDF 反推 box 与六个签名位坐标，`diff` 显示与原 profile 的偏差；换图签模板不用手工量。

## 结果判定

- `✓` 源图幅与 PDF 实际图幅一致；`✗` 不一致；`缺失` 没找到 PDF；`未识别` 尺寸不在图幅表与边距区间；`读取失败` 加密/损坏；`源图幅缺失` 清单该列为空。
- 宽差/高差按“裁切尺寸”计算（页面尺寸减两侧出图边距），不要把 15mm 白边算成图幅差。
- 文件名匹配顺序：精确名 > 去扩展名 > 图号词边界 > 图号子串；全角括号、空格、`-001` vs `-0010` 都能处理，匹配方式写进报告。
- 源图幅为空时判定为“源图幅缺失”，但 PDF 能认出图幅时仍生成签字 PDF，避免漏签字位。

## 换项目只换 profile

`profiles/<项目>.json` 承载全部业务规则：列名别名、PDF 文件名模板（如 `{external_code}{revision}{status} ({drawing_no}).pdf`）、图幅表与加长档位、边距容差、签字框尺寸与六个签名位坐标、报告列。签字框按「图幅框右下角」定位，不按整页右下角，换纸型不会漂；新模板优先用 `calibrate` 生成，特殊图幅再在 `stamp.size_overrides` 里覆盖。

## 必须守住的边界

- 只在本地处理 PDF，不上传外部服务；文件属 CNPE 产权，输出目录自己控制。
- 签字框只是**空白签字位**，不填姓名、不生成签名或印章；真实签署仍走人工流程。
- `run` 只校核每份 PDF 的首页；多页图册需要拆分，或先用 `detect --page all` 逐页确认，校核全部页面的版本尚未实现。
- 加密 PDF 会以 `PDF_ENCRYPTED` 点名，不要静默跳过。
- 依赖 PyMuPDF 与 openpyxl。内网无法在线安装时，随资源包/插件目录下发 wheel；跑不起来先查这两个包（`pymupdf` 与老版本 `fitz` 都兼容）。
