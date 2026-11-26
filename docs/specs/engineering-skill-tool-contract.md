# 工程技能与执行器的工具契约

## 背景

`packages/services/src/engineering/skills` 下的 22 份技能正文来自 PKPM Agent，
按原厂 Agent 的工具集写成：`python_executor`、`shell_executor`、`use_skill`、
`ask_user_question`。Reactor 把它们内置成 MCP 服务 `engineering` 之后，
模型看到的工具名是 `mcp__engineering__run_engineering_script` 等，正文里的原厂
名字一个都不存在。

后果不是「名字不好看」，而是模型照正文操作时直接调空：连接、检索、执行三步
全部落在不存在的工具上。技能正文是产品能力的一部分（缺了模型会写出错误脚本），
所以这属于功能缺陷，不是文档瑕疵。

## 目标

技能正文只描述 Reactor 真实存在的工具与变量。模型读到的每一句「用 X 做 Y」，
X 都必须是当前会话里可调用的东西。

## 工具映射（唯一裁决表）

| 正文原写法 | Reactor 实际入口 | 说明 |
| --- | --- | --- |
| `python_executor` / `python_executor(code=...)` | `mcp__engineering__run_engineering_script`（`server` + `code`） | 会话常驻、只有 print 返回 |
| `python_executor` 用于计算/校核场景 | `mcp__engineering__run_verified_engineering_script` | 强制预检 + 证据判定 |
| `python_executor(file_path=..., timeout=...)` | 把文件内容读入 `code` 再调用同一工具 | 执行器不接受 `file_path` |
| `shell_executor` | `Bash` | 平台 shell |
| `use_skill(name, file=...)` | `Skill`（`skill` 参数） | 读正文/参考文件 |
| `use_skill(name, run=..., run_args=...)` | `Bash`：`python <技能目录>/<run> <run_args>` | Reactor 的 `Skill` 只加载指令，不执行脚本 |
| `ask_user_question` | `AskUserQuestion` | |

## 执行环境变量

技能正文大量依赖 `WORKSPACE_DIR`（会话工作目录）。执行器必须在每次执行前注入：

| 变量 | 值 | 缺失后果 |
| --- | --- | --- |
| `WORKSPACE_DIR` | 执行器 `workDir`，未配置时取进程 cwd | `os.path.join(WORKSPACE_DIR, ...)` 直接 `NameError` |

`WORKSPACE_DIR` 用字符串常量注入而不是 `os.getcwd()`：软件是独立进程，相对路径
不会解析到会话目录，正文要求拼绝对路径，变量值必须就是绝对路径。

## 状态与所有权

| 项 | 所有者 | 说明 |
| --- | --- | --- |
| 工具名 | `packages/services/src/engineering/agent-tools.ts` | 单一来源；正文只能引用它 |
| 注入变量 | `packages/services/src/engineering/executor/inject-stubs.ts` | 与辅助函数同处注入 |
| 技能正文 | `packages/services/src/engineering/skills/**` | 只描述上述两者，不自造工具 |

## 验收场景

1. 正文里不再出现 `python_executor`、`shell_executor`、`use_skill`、`ask_user_question`
   作为可调用工具名。
2. 任意一份技能正文提到的 `mcp__engineering__*` 工具，都能在 `tools/list` 里找到。
3. 注入脚本后 `WORKSPACE_DIR` 是存在的绝对路径字符串；未配置 workDir 时等于进程 cwd。
4. `pnpm test:engineering` 覆盖：工具名一致性、注入变量存在性。

## 不做

- 不给原厂工具名加别名。别名会让「正文写错」继续静默通过，掩盖真实缺口。
- 不改技能正文里的工程知识、参数、坑点记录。
