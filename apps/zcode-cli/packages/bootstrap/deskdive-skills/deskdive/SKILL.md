---
name: deskdive-desktop
description: "Use when the user asks to see or operate the local Windows desktop: take a real screenshot, click, type, press keys, scroll, drag, launch apps, focus windows, or complete any GUI task on the user's machine through the built-in DeskDive MCP server (desktop_observe / desktop_act / overlay_annotate / session_status / session_resume / session_stop)."
when_to_use: "Any task that needs the local desktop GUI (screen look / mouse / keyboard). File edits, shell commands, and web APIs do not need it. On macOS/Linux, or when the `deskdive` MCP server is not connected, do not attempt desktop control."
---

# DeskDive 桌面控制

本机桌面由 **DeskDive** 引擎驱动（独立进程，MCP server 名 `deskdive`）。它给你 6 个工具，
全部是"先观察、再动作、再观察"的有状态会话（session）。规则很硬：不带最新信封（envelope）的动作会被拒。

## 工具

| 工具 | 作用 |
| --- | --- |
| `desktop_observe` | 截取不含 HUD 的真实桌面 JPEG，返回 `envelope`、`observation_id`、`bounds`、`monitors`、`active_window`、`pointer`、`width`/`height`。可选 `monitor_id` / `max_size: [w,h]` / `roi` / `since_observation_id`。 |
| `desktop_act` | 提交 **一个** 动作或语义更新，必须带最近一次观察得到的 `envelope`。 |
| `overlay_annotate` | 在截图上叠加圆圈/框/箭头/文字标注（空数组清空）；审查期间不可用。 |
| `session_status` | 读当前会话状态与 revision 计数（无参数）。 |
| `session_resume` | 只读检查本机控制是否已恢复；**不能**清除暂停、停止、编辑或待确认审查（无参数）。 |
| `session_stop` | 停止自动化、释放按住的输入并刷新音频/覆盖层（无参数）。多步任务收尾时调用。 |

## 黄金循环

1. 调 `desktop_observe`（不传参数看全屏；要看清细节再传 `roi` 或 `max_size`）。
2. 从返回的 JSON 里取 `envelope` 原样使用；据此决定下一步。
3. 调 `desktop_act`，参数为 `{ "envelope": <原样>, "action": { ... } }`（或 `update`，见下）。
4. 重新 `desktop_observe` 验证结果，再决定下一步。**没有观察到结果，不要声称成功。**

`envelope` 字段：`session_id`、`generation_id`、`seq`、`command_id`、`scene_revision`、`observation_id`。
这些值必须逐字来自最近一次工具返回，不要自己编造或修改；同一信封多次提交会被 `nack`（stale），
此时重新 `desktop_observe` 拿新信封再试。

## 动作格式（`action`，恰好一个键）

```json
{"click": {"target": {"point": {"x": 0.5, "y": 0.3}}, "button": "left", "count": 1}}
{"click": {"target": {"query": "保存"}, "button": "left", "count": 1}}
{"move":  {"target": {"point": {"x": 0.4, "y": 0.4}}}}
{"drag":  {"from": {"point": {"x": 0.3, "y": 0.3}}, "to": {"point": {"x": 0.6, "y": 0.6}}}}
{"scroll": {"target": {"point": {"x": 0.5, "y": 0.5}}, "delta": -3}}
{"text": "要输入的文本"}
{"key": {"chord": ["Ctrl", "S"]}}
{"wait": {"secs": 1, "nanos": 0}}
{"inspect": {"target": {"point": {"x": 0.5, "y": 0.5}}}}
```

- **坐标是归一化 `[0,1]`**，相对整个虚拟桌面（`bounds`），即使你观察时传了 `roi`/`max_size` 也一样；
  用 `bounds` 把截图像素换算成归一化坐标。
- `target` 可以给 `{"point":{x,y}}`（显式坐标），也可以给 `{"query":"可见文字"}`（按界面文字定位）。
- `text` 走 Unicode 注入，适合普通输入框；`key.chord` 是真实按键，适合快捷键、方向键、单字符按键
  （修饰键写 `Ctrl` / `Shift` / `Alt` / `Win`，例：`["Ctrl","Shift","Tab"]`、`["Enter"]`、`["Down"]`）。
- **一次只做一件事**：每个 `desktop_act` 只放一个原子动作，做完就观察，别把多步串成盲操作。
- 写操作/危险动作不要拼手速：一个动作 → 看一眼 → 下一个动作。

## 语义更新（`update`，代替逐级点 UI）

需要"打开网址 / 启动应用 / 聚焦窗口 / 粘贴剪贴板"这类原生操作时，用 `update` 而不是盲点：

```json
{"envelope": <原样>, "update": {"semantic_action": {
  "intent": "launch_app", "target": "notepad.exe", "expected_effect": "打开记事本窗口"
}}}
```

`intent` 取 `open_url` / `launch_app` / `focus_window` / `clipboard_paste`；`target` 是具体目标；
`expected_effect` 写明期望结果。

## 返回状态怎么处理

`desktop_act` 返回 `status`：

- `executed` / `verified` / `applied_unverified`：已执行，接着 `desktop_observe` 验证。
- `planned`（`executed:false`）：DryRun 计划，没有真的动。
- `reviewing`：**等本机确认**。动作被门控（StepConfirm / 破坏性操作）挂起，需要用户在 DeskDive
  桌面悬浮 HUD 上点确认。此时停下来，明确告诉用户"请在 DeskDive 悬浮条上确认这一步"，等待后再观察。
- `block`：被门控拦下（可带 `outcome`）。不要反复重试同一动作。
- `nack`：信封过期/不匹配（带 `current_generation`/`current_revision`），重新 `desktop_observe` 用新信封重试。
- 报错 `data.state` 为 `paused` / `review` / `stopped` 等阻塞态：见下条。

## 暂停与确认（MCP 处理不了的部分）

- 用户动一下物理键鼠，DeskDive 会自动 **Paused**；风险动作会进入 **待确认（review）**。
- **MCP 清不掉暂停，也代批不了确认**：`session_resume` 只是只读检查。
  遇到阻塞态时，把 `session_status` 的状态告诉用户，请用户到 DeskDive 桌面悬浮 HUD
  （或控制台窗口）点继续 / 确认，然后再重试。
- **终止（terminated）**：本对话里的 DeskDive 会话已作废，MCP 无法重新拉起；不要反复重试。
- 仅"仅 DeskDive"引擎下桌面能力会随会话作废而不可用；"自动"引擎见下方兜底。
- 不要用 `deskdive mcp --headless` 方式接——没有 HUD 就没法确认。

## 自动模式的兜底：Reactor 原生 computer-use

设置页「桌面控制引擎」为默认的“自动”时，DeskDive 与 Reactor 原生 computer-use 同时可用：

1. **优先 DeskDive**：仍按上面的 observe → act → observe 循环操作。
2. DeskDive 返回 `session is currently paused.` / `session is currently terminated.`，且
   `session_status` 证实会话处于阻塞态、HUD 也无法恢复时：**不要继续重试 DeskDive**，
   改走 `node_repl` 中的官方 computer-use 能力（见 computer-use 文档/技能）完成剩余操作，
   并告知用户已切换到 Reactor 原生桌面控制。
3. 如果 `node_repl` 里 computer-use 也不可用（如插件未启用），如实告诉用户当前桌面控制不可用，
   不要假装操作成功。

“仅 DeskDive”引擎没有这条兜底；“仅 Reactor 原生”引擎下 `deskdive` MCP 根本不会连接。

## 收尾

多步桌面操作结束后：调用 `session_stop` 释放输入与覆盖层；然后向用户汇报做了什么、观察到的最终状态。
如果中途停住，说明停在哪一步、需要用户做什么。