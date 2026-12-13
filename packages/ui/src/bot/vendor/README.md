# vendor/ds-bot-client

DS-Bot 的浏览器端视图代码，来源 [Fei2411/DS-Bot](https://github.com/Fei2411/DS-Bot)。
Apache-2.0（见 `LICENSE-ds-bot.txt`）。

- 基线：**v0.3.2** 的 `ds-bot/src/client/`（102 个文件 / 24,976 行）。
- 已按能力从 **v0.3.8 / v0.3.9 / v0.3.10** 回补部分文件，清单与逐项判定见
  [`docs/specs/bot-upstream-absorption.md`](../../../../../docs/specs/bot-upstream-absorption.md)。
- 第二轮从 **v0.4.3** 吸收 6 个纯前端模块（diff / 高亮 / 数学 / 文件引用 / 图片灯箱与缓存），
  见 [`docs/specs/bot-upstream-0.4.3-absorption.md`](../../../../../docs/specs/bot-upstream-0.4.3-absorption.md)。
  注意 0.4.0 起上游客户端从 `src/client/` 挪到 `app/ui/src/`，**不能按路径对应**，只能按能力筛。
- `ds-bot-app.css`：自上游 `app/ui/src/app.css`（窗口外壳样式）。

## 升级方式：**不再是整目录覆盖**

早期约定是「原样拷贝，上游升级时整目录覆盖」。这条约定**已经不成立**：

- 18 个既有文件带 `[Reactor 本地定制]` 注释（群搜索、任务板、改动审查、通知开关、
  拖拽排序、设置台分组导航等）。2026-12-12 起另有 6 个文件的 `call` 改走桥接：
  `index.js` / `cells.js` / `details-drawer.js` / `agent-cards.js` / `local-agents-page.js` /
  `side-chat.js`（连同 `group-search.js`，`./api.js` 在 Reactor 侧已无引用）。
  升级时以 `grep -rl "Reactor 本地定制" .` 的实际结果为准，不要按这里的数字。
- 另有 7 个从上游回补的文件（`overlay-boundary.js` / `reading.js` / `motion-rest.js` /
  `polling.js` / `bot-tasks.js` / `bot-model-batch.js` / `bot-models-page.js`）。
- 以及第二轮从 0.4.3 吸收的 9 个（`myers-diff.js` / `code-highlight.js` / `math-render.js` /
  `file-references.js` / `image-lightbox.js` / `image-cache.js` /
  `composer-trigger.js` / `approval-shortcut.js` / `approval-helpers.js`），
  其中 `math-render.js` / `code-highlight.js` / `enter-key.js` / `overlay-hooks.js`
  有本地改动（见各自文件头注释）。
- `composer-trigger.js` 与 `approval-shortcut.js` 是**从上游大文件里摘出来的子集**
  （上游 `composer-menus.js` 520 行 / `approval-dock.js` 400+ 行，其余部分依赖
  DSH 宿主，Reactor 用不上）。文件名与上游不同，升级时要回原文件找对应函数。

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
