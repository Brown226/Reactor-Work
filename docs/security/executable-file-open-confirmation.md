# 可执行类文件的打开确认

> 状态：已实施（2026-11-26，摘取上游 v4.0.0 `a4b44451`）
> 上游来源：ZCode v4.0.0 `docs/file-preview-open-apps.md`「可执行类文件的打开确认」节
> 关联：[主窗口导航边界](./main-window-navigation-boundary.md)、[Deep link 与项目信任边界](./deep-link-project-trust-boundary.md)

## 1. 背景

文件名后缀决定系统用哪个应用处理文件。`.terminal`、`.command`、`.scpt`、`.bat`、`.lnk`、`.desktop`
等文件交给系统打开时，会直接执行命令或脚本，与「查看文件」的预期不符。

已发生的真实缺陷：导入分享把发布者可控的文件名落成 `.terminal`，用户点击「在 终端 中打开」
就执行了其中的命令。导入侧已修复落盘扩展名；本规格是**所有本机文件经系统关联打开时的第二道防线**。

## 2. 行为契约

- **desktop main 是唯一裁决点**：`openFileWithApplication` 在启动系统应用前判定，renderer 不参与，
  伪造的 IPC 也绕不过。
- 命中任一条件即需要确认：
  1. 文件名后缀（NFKC 规范化、小写、取最后一段）在**当前平台**的可执行类后缀表中；
     路径本身或其符号链接真实目标命中即算。
  2. macOS 上所选应用会把文件当脚本执行（终端、iTerm2、脚本编辑器、Automator，按 bundle identifier 判定），
     无论后缀是什么。
- 命中时弹原生确认框，说明该文件可能执行命令并显示文件名；**默认按钮和 Esc 都是「取消」**。
- 用户取消返回 `{ success: true, cancelled: true }`：取消是用户选择，不弹「打开失败」提示。
- **只确认，不禁止**：用户自己的脚本仍能在确认后打开。
- 工作区编辑器（`openInEditor`）和文件管理器定位不经系统关联执行文件，不弹确认。
- 文案跟随应用当前语言（zh-CN / en-US / ja-JP / ru-RU / ko-KR）。

## 3. 后缀表（按平台区分）

只列该平台交给系统打开时会执行的类型，避免对 `.js`、`.sh` 等普通源码在不会执行的平台上反复打扰。

| 平台 | 后缀 |
| --- | --- |
| macOS | app, command, tool, terminal, scpt, scptd, applescript, workflow, action, pkg, mpkg, fileloc, inetloc, webloc, mobileconfig, jar, osax, prefpane |
| Windows | exe, com, bat, cmd, ps1, psm1, vbs, vbe, js, jse, wsf, wsh, hta, lnk, url, scr, pif, msi, msp, reg, cpl, inf, appref-ms, settingcontent-ms, jar |
| Linux | desktop, sh, run, appimage, jar |

## 4. 状态所有者

| 状态 | 所有者 |
| --- | --- |
| 后缀表、脚本类应用身份、确认对话框文案 | `packages/desktop/src/main/file-open-apps/executableOpenGuard.ts` |
| 打开前的判定与取消语义 | `packages/desktop/src/main/file-open-apps/index.ts`（`createFileApplicationService`） |
| 确认回调注入 | `packages/desktop/src/main/desktopMainIpcPlatform.ts` 与 `desktopMainIpcRemote.ts` |
| 语言 | 由 `createExecutableFileOpenConfirmer(getLocale)` 注入，不自持状态 |

无持久状态；确认结果不记忆，每次打开都判定。

## 5. 验收场景

1. 在 Windows 上对 `.bat` / `.lnk` / `.ps1` 选择任意应用打开 → 弹确认；点「取消」返回
   `{ success: true, cancelled: true }` 且进程未启动。
2. 对 `.txt` / `.md` / `.png` 打开 → 不弹确认，直接启动。
3. 文件名经 NFKC 归一后仍是可执行类（如全角后缀）→ 弹确认。
4. 路径是指向可执行类文件的符号链接，或符号链接目标才是可执行类 → 弹确认。
5. macOS 上用「终端」或「脚本编辑器」打开任意文件 → 弹确认。
6. 工作区编辑器打开与文件管理器定位 → 不弹确认。
