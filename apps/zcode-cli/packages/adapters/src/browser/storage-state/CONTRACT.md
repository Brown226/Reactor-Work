# 浏览器存储状态

`--browser-use=headless` 时，把用户准备的 cookies 与 localStorage 注入新建的 browser context，
让 headless 会话带着已登录状态访问站点。

- 默认位置 `<home>/.reactor/cli/browser-state.json`；`--browser-state <path>` 显式指定，
  `--no-browser-state` 关闭。两个开关互斥，且都要求 `--browser-use=headless`。
- 默认位置按 `os.homedir()` 规则解析：Windows 只认 `USERPROFILE`，其他平台认 `HOME`。
- 默认文件缺失是正常状态（返回 `undefined`，不报错）；显式指定的文件缺失、不是普通文件、
  JSON 不合法或 schema 不匹配都失败关闭，不静默跳过。
- 未知字段只提示不丢弃整份文件；文件权限过宽时提示 `chmod 600`，不改动文件。
- 只读：不创建目录、不写回、不迁移文件。
