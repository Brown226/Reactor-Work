# vendor/ds-bot-client

DS-Bot 的浏览器端视图代码，来源 [Fei2411/DS-Bot](https://github.com/Fei2411/DS-Bot)。
Apache-2.0（见 `LICENSE-ds-bot.txt`）。

- 基线：**v0.3.2** 的 `ds-bot/src/client/`（102 个文件 / 24,976 行）。
- 已按能力从 **v0.3.8 / v0.3.9 / v0.3.10** 回补部分文件，清单与逐项判定见
  [`docs/specs/bot-upstream-absorption.md`](../../../../../docs/specs/bot-upstream-absorption.md)。
- `ds-bot-app.css`：自上游 `app/ui/src/app.css`（窗口外壳样式）。

## 升级方式：**不再是整目录覆盖**

早期约定是「原样拷贝，上游升级时整目录覆盖」。这条约定**已经不成立**：

- 18 个既有文件带 `[Reactor 本地定制]` 注释（群搜索、任务板、改动审查、通知开关、
  拖拽排序、设置台分组导航等）。
- 另有 7 个从上游回补的文件（`overlay-boundary.js` / `reading.js` / `motion-rest.js` /
  `polling.js` / `bot-tasks.js` / `bot-model-batch.js` / `bot-models-page.js`）。

升级时必须：

1. 先 `grep -rl "Reactor 本地定制" .` 列出全部定制点；
2. 按文件逐个比对上游新旧版本、重放定制，而不是整目录覆盖；
3. 改动一律带 `[Reactor 本地定制]` 注释，并写清「上游哪一版、哪个 PR」。

## 与上游的固定差异

1. `import ... from './dsh-primitives.js'` 由 `../../adapters/primitives.js` 顶替
   （上游桌面壳用同样手法解耦 dsh 私有包，只是把 45 行实现放在 `app/ui/src/primitives.js`）。
2. `reading.js` 的 `reportError(error)` 改为 `noteClientError('reading', error)`：上游那个
   名字是模块作用域注入，Reactor 没有。
3. `overlay-boundary.js` 的 `actions?.notice?.(...)` 改为 `actions?.reportError?.(...)`：
   Reactor 用 `ui.toast`，没有 `notice`。
4. 若干 JS 模块的 CSS 导出（`bot-tasks.js` 的 `TASKS_CSS`、`bot-models-page.js` 的
   `BOT_MODELS_CSS`）由 `packages/ui/src/bot/vendor-shims.d.ts` 的 ambient 声明放宽成 `any`。
