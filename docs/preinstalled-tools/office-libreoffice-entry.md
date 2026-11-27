# office 插件统一 LibreOffice 入口

## 状态

- 阶段：已实现（预装工具链就绪后才有意义）
- 上游对齐：v4.0.0 `a4b44451` 的 `zcode_libreoffice.py` + `libreoffice-profile`
- 前置：`docs/preinstalled-tools/internal-deployment.md`（预装工具链）

## 问题

四个文档插件（documents / pdf / presentations / spreadsheets）都需要 LibreOffice 做格式转换。
直接调 `soffice` 有三个问题：

1. **不知道用哪个 LibreOffice**。用户机器上可能有系统版本，也可能有 ZCode 预装的受管版本；
   插件不该自己判断优先级。
2. **公式缓存不更新**。LibreOffice 打开 xlsx 时默认不重算公式，转换出的 PDF/图片里公式是旧值
   或空白。
3. **profile 污染**。多个会话并发转换会抢同一个用户 profile，出现锁冲突或配置串扰。

## 方案

每个插件带一份 `scripts/zcode_libreoffice.py`（四份内容完全相同，上游如此）+ 一份
`scripts/libreoffice-profile/` 模板。

### 调用边界

```text
插件 skill / MCP server
  │  python scripts/zcode_libreoffice.py <check|run|recalc> [args]
  ▼
zcode_libreoffice.py
  │  1. 选可执行文件：受管版本（预装）优先，否则系统版本
  │  2. 复制 profile 模板到临时目录（隔离，含 RecalculateAndSave 宏）
  │  3. 带 -env:UserInstallation 启动 soffice
  │  4. 等待结束，返回结构化结果
  ▼
soffice（受管或系统）
```

### 三个子命令

| 命令 | 用途 | 输出 |
| --- | --- | --- |
| `check` | 探测可用性 | `{"status":"ready","source":"managed\|system","version":"...","executable":"..."}` |
| `run` | 执行任意 soffice 参数 | 透传 stdout/stderr |
| `recalc` | 重算并保存 xlsx/ods | 原地写回缓存值 |

`source` 字段区分受管/系统版本：`managed` 表示用了预装版本。

### profile 模板

`libreoffice-profile/user/basic/Standard/ZCode.xba` 是 LibreOffice Basic 宏：

```basic
Sub RecalculateAndSave
  ' 打开文档 → calculateAll() → store() → close
End Sub
```

`recalc` 子命令通过 `vnd.sun.star.script:Standard.ZCode.RecalculateAndSave` 调用它。

**为什么必须用宏**：命令行没有「重算并保存」的等价参数。`--convert-to` 只做转换，不改源文件；
`--headless --calc` 打开文件但不保证重算。

## 与预装工具链的关系

脚本读两个环境变量：

| 变量 | 作用 |
| --- | --- |
| `ZCODE_PREINSTALLED_TOOLS_AVAILABLE` | 预装工具是否就绪（=1 才尝试受管版本） |
| `PATH` 里的 `bin/` 目录 | `zcode-soffice` 入口的位置 |

**未就绪时的行为**：脚本报 `not-ready`（exit 69），提示用户去「帮助 → 预装工具」查看，
或按 `env_setup/setup.md` 自行安装。**不会静默降级到系统版本**——那是用户的选择，不是插件的。

## seed 路径

`OFFICIAL_OFFICE_INVOCATION_PATHS`（`bootstrap/src/app/official-plugin-definitions.ts`）：

```ts
"scripts/zcode_libreoffice.py",
"scripts/libreoffice-profile/user/registrymodifications.xcu",
"scripts/libreoffice-profile/user/basic/script.xlc",
"scripts/libreoffice-profile/user/basic/dialog.xlc",
"scripts/libreoffice-profile/user/basic/Standard/script.xlb",
"scripts/libreoffice-profile/user/basic/Standard/dialog.xlb",
"scripts/libreoffice-profile/user/basic/Standard/ZCode.xba",
```

缺任一项时 seed 会拒绝生成官方插件缓存（`requiredSeedPaths` 的语义），而不是产出一个
「能启动但转换会退化成直接调 soffice」的残缺插件。

**版本号必须同时升**：`requiredSeedPaths` 变了就换新缓存目录，否则旧缓存没有这些文件。

## 验收场景

1. 预装工具就绪 → `check` 返回 `source: "managed"` + 预装版本号。
2. 预装未就绪 → `check` 返回 `not-ready`（exit 69），提示去设置页，不降级到系统版本。
3. `recalc` 一个含公式的 xlsx → 公式被重算，缓存值写回源文件。
4. 并发转换两个文件 → 各自用独立的临时 profile，不冲突。
5. seed 时缺 `ZCode.xba` → 拒绝生成缓存。

## 实测记录（2026-11-27）

预装工具链就绪后实测：

```text
$ python scripts/zcode_libreoffice.py check
{"status":"ready","source":"managed","version":"26.8.1.1",
 "executable":"...\\.reactor\\preinstalled-tools\\development\\bin\\zcode-soffice.EXE"}

$ python scripts/zcode_libreoffice.py recalc --timeout 480 probe.xlsx
（无输出，exit 0）

$ python -c "print(load_workbook(..., data_only=True)['A2'].value)"
2        # 源文件是 =1+1，说明宏真的执行了
```

**注意**：首次 `recalc` 需要初始化 LibreOffice profile，耗时可能超过默认 120s。
调用方应传更大的 `--timeout`（实测 480s 足够）。

## 相关文件

| 路径 | 作用 |
| --- | --- |
| `<plugin>/scripts/zcode_libreoffice.py` | 统一入口（四份相同，416 行） |
| `<plugin>/scripts/libreoffice-profile/` | profile 模板（含 `ZCode.xba` 宏） |
| `<plugin>/scripts/README.md` | 脚本目录说明 |
| `<plugin>/skills/<skill>/env_setup/` | 未预装时的安装引导 |
| `bootstrap/src/app/official-plugin-definitions.ts` | `OFFICIAL_OFFICE_INVOCATION_PATHS` + 版本号 |
