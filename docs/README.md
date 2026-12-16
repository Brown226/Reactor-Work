# Reactor 文档

本目录存放 Reactor（ZCode 二开产品）相关的设计与工程文档。

文档按**完成状态**分两类存放，文件名前缀即状态标记：

- **`未完成-*.md`**：仍在推进的方案 / 计划 / 缺陷清单，归入 [`未完成/`](未完成/) 子目录。
- **`已完成-*.md`**：已按源码核实落地的契约、规范与实测报告，归档在 [`已完成/`](已完成/) 子目录。

## 主题分类目录

根目录只保留 `README.md` 与少量跨主题单篇文档；状态前缀文档分别归入 `未完成/` 与 `已完成/`，其余无前缀的散落文档已按主题归入下列子目录，便于按领域检索。
归类脚本为 `scripts/organize-docs.mjs`（只移动、不删除，目标同名时跳过），新增文档时按同一主题放入对应目录即可。

> 2026-12-07 清理：移除上游文档镜像 `electron/docs`、`webdriverio/`、`knip/` 和历史实施计划
> `superpowers/`。需要查 Electron / WebdriverIO / knip 文档时直接访问上游官网。

| 目录 | 文档数 |
| --- | --- |
| [`electron/`](electron/) | 7 |
| [`working-memory/`](working-memory/) | 260 |
| [`ui/`](ui/) | 176 |
| [`issues/`](issues/) | 131 |
| [`testing/`](testing/) | 92 |
| [`browser-use/`](browser-use/) | 53 |
| [`misc/`](misc/) | 53 |
| [`desktop/`](desktop/) | 51 |
| [`cua/`](cua/) | 45 |
| [`chat/`](chat/) | 43 |
| [`monitoring/`](monitoring/) | 35 |
| [`v4-refactor/`](v4-refactor/) | 33 |
| [`plugins/`](plugins/) | 31 |
| [`已完成/`](已完成/) | 53 |
| [`未完成/`](未完成/) | 57 |
| [`model/`](model/) | 28 |
| [`architecture/`](architecture/) | 22 |
| [`plans/`](plans/) | 21 |
| [`coding-plan/`](coding-plan/) | 20 |
| [`web-remote-control/`](web-remote-control/) | 20 |
| [`archive/`](archive/) | 19 |
| [`zcode/`](zcode/) | 17 |
| [`git/`](git/) | 16 |
| [`specs/`](specs/) | 15 |
| [`agents/`](agents/) | 14 |
| [`builtin-provider-maintenance/`](builtin-provider-maintenance/) | 14 |
| [`remote/`](remote/) | 14 |
| [`performance/`](performance/) | 13 |
| [`mcp/`](mcp/) | 12 |
| [`settings/`](settings/) | 11 |
| [`trace/`](trace/) | 11 |
| [`conversation/`](conversation/) | 10 |
| [`design/`](design/) | 10 |
| [`task/`](task/) | 10 |
| [`cua-permission-broker/`](cua-permission-broker/) | 9 |
| [`off-peak-task/`](off-peak-task/) | 9 |
| [`bots/`](bots/) | 8 |
| [`oauth/`](oauth/) | 8 |
| [`analysis/`](analysis/) | 7 |
| [`dynamic-workflow/`](dynamic-workflow/) | 7 |
| [`plan/`](plan/) | 7 |
| [`runtime-tools/`](runtime-tools/) | 7 |
| [`migration/`](migration/) | 5 |
| [`product/`](product/) | 5 |
| [`windows/`](windows/) | 5 |
| [`workspace/`](workspace/) | 5 |
| [`wsl/`](wsl/) | 5 |
| [`adr/`](adr/) | 5 |
| [`automation/`](automation/) | 4 |
| [`ci/`](ci/) | 4 |
| [`cli/`](cli/) | 4 |
| [`external-agent/`](external-agent/) | 4 |
| [`cloud-content/`](cloud-content/) | 3 |
| [`feedback/`](feedback/) | 3 |
| [`highspeed/`](highspeed/) | 3 |
| [`onboarding/`](onboarding/) | 3 |
| [`session/`](session/) | 3 |
| [`shell/`](shell/) | 3 |
| [`usage/`](usage/) | 3 |
| [`context/`](context/) | 2 |
| [`files/`](files/) | 2 |
| [`marketing/`](marketing/) | 2 |
| [`project/`](project/) | 2 |
| [`security/`](security/) | 2 |
| [`site/`](site/) | 2 |
| [`web-share/`](web-share/) | 2 |
| [`审查板块原始数据/`](审查板块原始数据/) | 2 |
| [`brand/`](brand/) | 1 |
| [`i18n/`](i18n/) | 1 |
| [`permission/`](permission/) | 1 |
| [`todo/`](todo/) | 1 |
| [`tools/`](tools/) | 1 |
| [`upstream/`](upstream/) | 1 |
| [`web/`](web/) | 1 |
| [`上游合并评估-v3.16.2/`](上游合并评估-v3.16.2/) | 1 |

## 未完成（进行中 / 已取消 / 历史记录）

> 状态复核：2026-11-27，以当前源码为准；逐项证据见文末「状态依据」。文档头部另有各自的最新状态注记。

| 文档 | 状态与剩余 |
| --- | --- |
| [未完成-Agents集群-Bot模块-阶段总结-v1.md](未完成/未完成-Agents集群-Bot模块-阶段总结-v1.md) | **暂停（2026-12-15）**：专家/团队形态对齐、主持拆工、per-bot 隔离、主 Bot 自建 Agent（CreateBot/MessageBot）均已落地，单测与四包 tsc 通过；剩余：界面实测、后台会话不接单（切走即 60s 超时）、协议侧「Bot 会话」标记未做。 |
| [未完成-服务端接线-方案-v1.md](未完成/未完成-服务端接线-方案-v1.md) | **P1–P4 均已在代码落地**（登录/模型出口、技能下发、Agent 下发、用量上报与策略）。剩余：真机验收 A1–D13；U7（provider 改坏/删除后重新登录恢复）待验。 |
| [未完成-服务端接线-P4-用量上报与策略.md](未完成/未完成-服务端接线-P4-用量上报与策略.md) | 端侧接线与两类闸、审计上行均完成（§15/§17）。剩余：桌面真机 A1–D13。 |
| [未完成-审计补全-方案-v1.md](未完成/未完成-审计补全-方案-v1.md) | 洞①管理操作审计、洞②端侧 tool/approval/policy_block 上报已实现并冒烟；剩余洞③真机验收 A1–A5/B6–B9/C10–C11/D12–D13，以及 21 文件提交/推送与多副本去重验证。 |
| [未完成-审查板块-方案-v1.md](未完成/未完成-审查板块-方案-v1.md) | M1/M2/M3a–c/M4b 已落地；未做：企业知识库「以库审文」（需数据）、图纸类视觉自检（另案）、Excel 双模板导入；M3c 端侧调用口径待统一。 |
| [未完成-审查板块-流程问题清单-v1.md](未完成/未完成-审查板块-流程问题清单-v1.md) | 13 条中 8 条全修 + 1 条半修（P2-2 数据待补）+ 1 条载体消失（P2-3）；仍开放 P3-1 快照生命周期、S-1 凭据密钥口径。 |
| [未完成-专家技能市场-方案-v1.md](未完成/未完成-专家技能市场-方案-v1.md) | M1 已实现；M2 部分（召唤专家、SKILL.md 预览、技能套件）；M3 使用案例/触发统计未做；统计卡、专家团/SkillHub 明确不做。 |
| [未完成-PDF阅读器-论文模式-spec-v1.md](未完成/未完成-PDF阅读器-论文模式-spec-v1.md) | P0a/P0b 已落地并补齐四页签；P1/P2 未做：缩略图/搜索、pdfResearchStore/ResearchPanel/「总结论文」、加密件 UI 错误态、截图/框选。 |
| [未完成-GenUI-消息体-最小内核-spec-v1.md](未完成/未完成-GenUI-消息体-最小内核-spec-v1.md) | P0 底座已落地并修复动作回传；P1/P2 未做：Table/Chart 等扩展节点、导出、调试开关、i18n、JSON Schema、节点数上限校验。 |
| [未完成-DWG看图-mlightcad接入方案.md](未完成/未完成-DWG看图-mlightcad接入方案.md) | P1/P2/P3 已实现，门禁全过；剩余：dev:web 登录后人工点开图纸、Chromium 109 回归、提交整理；LWPOLYLINE bulge 弧不渲染。 |
| [未完成-host生命周期与RPC断连修复-方案-v1.md](未完成/未完成-host生命周期与RPC断连修复-方案-v1.md) | F1（RPC fail-closed）与 F3（stderr 回放）仍在；**F2（host 异常退出自动 reload）随上游合并 `2c0fc9dd` 回退**，当前只清理不重建。 |
| [未完成-知识库-WeKnora远端接入-spec-v1.md](未完成/未完成-知识库-WeKnora远端接入-spec-v1.md) | P0 已实现并联调通过（2026-11-27）；P1 旧链路退役未做（sidecar / server knowledge / ui knowledge 仍在），部门映射未做。 |
| [未完成-知识库-sidecar-与检索链路-spec-v1.md](未完成/未完成-知识库-sidecar-与检索链路-spec-v1.md) | 已被 WeKnora 方案取代；本地 sidecar 链路代码仍在，按新方案 P1 退役，不再作为主路线。 |
| [未完成-模型直连分流-解决上游IP并发限制-spec-v1.md](未完成/未完成-模型直连分流-解决上游IP并发限制-spec-v1.md) | 代码已落地；剩余运行时验证（分流效果、双 provider 下拉、pruneStaleDirectProviders、并发分摊、桌面重打包、端到端冒烟）。 |
| [未完成-客户端模型分组按供应商简化-spec-v1.md](未完成/未完成-客户端模型分组按供应商简化-spec-v1.md) | 代码已落地（网关 hidden、同名直连优先、空壳扫描）；待内网运行时验证。 |
| [未完成-WEB端每浏览器登录会话与多用户隔离-spec-v1.md](未完成/未完成-WEB端每浏览器登录会话与多用户隔离-spec-v1.md) | 代码已落地；待 Linux 容器双账号 E2E 与 §10 九场景运行时验证。 |
| [未完成-WEB端每用户工作区与配额-spec-v1.md](未完成/未完成-WEB端每用户工作区与配额-spec-v1.md) | 后端已落地；前端接入个人工作区、上传落用户目录+配额校验、/ws 鉴权（P2）未做。 |
| [未完成-WEB端功能增强与验证计划-v1.md](未完成/未完成-WEB端功能增强与验证计划-v1.md) | 部分完成（Chromium 109/CORS/镜像/附件等已在 §2）；待做：登录后个人工作区、大文件上传配额、办公四件套生成验证、不可用功能置灰与令牌强制访问控制、企业 CA；§6 五项未勾。 |
| [未完成-工程软件MCP接入-工作交接-v1.md](未完成/未完成-工程软件MCP接入-工作交接-v1.md) | 第 1/2 优先已完成；剩余 references 216/238 为密文、98MB API 库入库方式、连接器覆盖、完整打包、PKPM/BIMBase 实机复验（需产品决策）。 |
| [未完成-REACTOR-REBRAND-PLAN.md](未完成/未完成-REACTOR-REBRAND-PLAN.md) | P1–P4 完成；P5 未做：插件市场 CDN 自建、反馈/社群链接、遥测开关；发布元数据 example.com 占位与 Logo 矢量源缺素材；`REACTOR_*` 主名经决策不做。 |
| [未完成-桌面Office编辑器-人机双写-spec-v1.md](未完成/未完成-桌面Office编辑器-人机双写-spec-v1.md) | **已取消（用户决策）**：当前树无 GenOffice / DocumentEditService；仅保留 Office 预览。 |
| [未完成-桌面Office编辑器-工作交接-v1.md](未完成/未完成-桌面Office编辑器-工作交接-v1.md) | **已取消（用户决策）**：Phase 1 骨架不在当前树；保留作归档记录，不再续做。 |
| [未完成-设置页弹窗化-spec-v1.md](未完成/未完成-设置页弹窗化-spec-v1.md) | 弹窗外壳/搜索/遮罩/返回已落地并经 CDP 实测；剩余：Escape 关闭、无 workspace 分支运行时验证。 |
| [未完成-MCP治理平面-spec-v1.md](未完成/未完成-MCP治理平面-spec-v1.md) | P0 已实现（注册表/工具快照/三档策略/relay 凭据托管/端侧两级强制）；P1+ 见 §8（按人 PAT、stdio 托管、多空间受众、审批服务端化等）。 |
| [未完成-开机自启-spec-v1.md](未完成/未完成-开机自启-spec-v1.md) | 设置开关/协议字段/偏好读写仍在；**main 侧 `setLoginItemSettings` 应用逻辑随上游合并回退**，当前开关不生效。 |
| [未完成-托盘跨平台-spec-v1.md](未完成/未完成-托盘跨平台-spec-v1.md) | win32/linux 已支持；darwin 仍 `return null`，macOS 模板图与菜单栏托盘未实现。 |
| [未完成-快捷输入浮窗-spec-v1.md](未完成/未完成-快捷输入浮窗-spec-v1.md) | 浮窗页面/preload/热键仍在；**main 未挂载 createQuickInputWindow，InjectComposerText/Attachment 无 main 生产者**，功能当前不可达。 |
| [未完成-启动封面层-spec-v1.md](未完成/未完成-启动封面层-spec-v1.md) | 未实现：renderer/index.html 无启动期主题内联脚本，白闪防护随上游合并回退。 |
| [未完成-启动可观测-事件循环lag-spec-v1.md](未完成/未完成-启动可观测-事件循环lag-spec-v1.md) | desktopEventLoopLagMonitor.ts 仍在，但 index.ts 未 start/stop，运行期无输出。 |
| [未完成-打开方式-文件关联-spec-v1.md](未完成/未完成-打开方式-文件关联-spec-v1.md) | 未实现：electron-builder 无 fileAssociations，main 无 open-file / argv 文件路径处理。 |
| [未完成-任务完成通知增强-spec-v1.md](未完成/未完成-任务完成通知增强-spec-v1.md) | 未实现：flashFrame / dock.bounce 随上游合并回退；当前桌面通知本身仍在。 |
| [未完成-IPC特权通道来源校验-spec-v1.md](未完成/未完成-IPC特权通道来源校验-spec-v1.md) | 未实现：isTrustedAppRendererUrl 与两通道 senderFrame 校验随上游合并回退。 |
| [未完成-系统侧内容交接composer-spec-v1.md](未完成/未完成-系统侧内容交接composer-spec-v1.md) | 共享通道类型与 renderer 消费端仍在；main 侧注入生产者回退，快捷输入也未挂载，当前链路无实际来源。 |
| [未完成-独立主题色accent-spec-v1.md](未完成/未完成-独立主题色accent-spec-v1.md) | 已被「外观设置收口」取代：accentColor 状态与壁纸让位逻辑保留，设置页 UI 已删除；本 spec 不再按原样实施。 |
| [未完成-研究插件-方案-v1.md](未完成/未完成-研究插件-方案-v1.md) | 待实施：research-plugin 目录、2 个 skill、definitions/SEA 接线、许可登记、冒烟。 |
| [未完成-经营分析插件-方案-v1.md](未完成/未完成-经营分析插件-方案-v1.md) | 待实施：analytics-plugin 目录、4 个 skill、definitions/SEA 接线、许可登记。 |
| [未完成-后续任务清单-审计-v1.md](未完成/未完成-后续任务清单-审计-v1.md) | 2026-09-30 历史审计记录；保留作当时证据，状态以各文档最新头注与本索引为准。 |
| [brand/未完成-README.md](brand/未完成-README.md) | 品牌素材：应用图标全套、启动页/About、托盘、dmg 背景已完成；待补矢量源 SVG、字标组件、托盘简化图标、单色/反白版本。 |

## 已完成（已归档）

### 2026-11-27 本轮核实归档

| 文档 | 内容 |
| --- | --- |
| [已完成-管理台与用户面端口分离-spec-v1.md](已完成/已完成-管理台与用户面端口分离-spec-v1.md) | 身份服务单进程双端口：8791 用户面（/admin 与 /console 404）、8792 管理面；部署与冒烟已落地。 |
| [已完成-模型能力自动检测-spec-v1.md](已完成/已完成-模型能力自动检测-spec-v1.md) | 拉取模型时三级能力兜底（上游/快照/名字推断）+ 显式探测；管理台探测接口与真实上游验证完成。 |
| [已完成-初始密码与强制改密-方案-v1.md](已完成/已完成-初始密码与强制改密-方案-v1.md) | 初始密码统一、AD 转本地、管理台重置密码、桌面自助改密与强制改密弹窗；810 账号与安装包已验证。 |
| [已完成-编程模式权限-方案-v1.md](已完成/已完成-编程模式权限-方案-v1.md) | 编程模式按部门/人员授权：服务端建表与下发、管理台页面、端侧白名单过滤与兜底；冒烟 35 项。 |
| [已完成-设置页-账号分区-方案-v1.md](已完成/已完成-设置页-账号分区-方案-v1.md) | 设置页账号分区：资料/组织/额度/安全，角色→数据范围映射；桌面与 Web 共用组件。 |
| [已完成-额度分配-方案-v1.md](已完成/已完成-额度分配-方案-v1.md) | 额度账本、规则 CRUD/子树继承/告警、429+policy_block 硬阻断、批量分配与端侧额度卡；smoke 113 项。 |
| [已完成-网关模型能力同步桌面端-方案-v1.md](已完成/已完成-网关模型能力同步桌面端-方案-v1.md) | 网关模型能力下发（context/max output/vision/tools/推理档）与桌面映射；两处缺陷已修并验证。 |
| [已完成-我的空间-方案-v1.md](已完成/已完成-我的空间-方案-v1.md) | 每用户 1GB 空间：磁盘布局、16 条接口、容量口径、回收站、分享、产物归集与前端面板；已实测。 |
| [已完成-file-tools拆三插件方案.md](已完成/已完成-file-tools拆三插件方案.md) | file-tools/ocr-tools/dwg-tools 按引擎分家，工具名不变；三包 build + stdio 冒烟 E2E-OK，SEA 资产采集已补。 |
| [已完成-隐藏远程连接入口-spec-v1.md](已完成/已完成-隐藏远程连接入口-spec-v1.md) | 新任务页工作区下拉隐藏「远程连接」；远程能力、SSHDialog 与已有远程 tab 恢复不动。 |
| [已完成-壁纸调色板与弹簧动效-spec-v1.md](已完成/已完成-壁纸调色板与弹簧动效-spec-v1.md) | 风景壁纸调色板接管 accent/主内容底色，用户显式 accent 优先；卡片弹簧动效；CDP 实测。 |
| [已完成-壁纸交叉淡入与场景模糊-spec-v1.md](已完成/已完成-壁纸交叉淡入与场景模糊-spec-v1.md) | 背景切换 240ms 交叉淡入 + 阅读模式叠加场景模糊；纯 CSS 属性驱动，无新增 store。 |
| [已完成-外观设置收口-spec-v1.md](已完成/已完成-外观设置收口-spec-v1.md) | 删除冗余「主题色」UI（保留状态与壁纸让位逻辑）；壁纸列表垂直滚轮映射横向滚动。 |
| [已完成-外观主题设置布局改造-spec-v1.md](已完成/已完成-外观主题设置布局改造-spec-v1.md) | 外观页改为竖向胶囊壁纸 + 三栏参数卡 + 强调色两列清单；不改数据模型。 |
| [已完成-背景主题作用域与设置分区调整-spec-v1.md](已完成/已完成-背景主题作用域与设置分区调整-spec-v1.md) | 背景只铺主内容区（[data-app-background-primary]）；设置分区顺序调整；侧栏远程入口隐藏。 |
| [已完成-全局文件拖入-spec-v1.md](已完成/已完成-全局文件拖入-spec-v1.md) | workspace shell 根容器对外部文件拖入做兜底，阻止 Electron 默认导航/白屏；不新增附件通道。 |
| [已完成-Windows-IME焦点恢复-spec-v1.md](已完成/已完成-Windows-IME焦点恢复-spec-v1.md) | Windows 下编辑器失焦/切回后双帧 rAF 重挂焦点并重置输入法；非 Windows 空清理。 |
| [已完成-富文本复制-CSS内联-spec-v1.md](已完成/已完成-富文本复制-CSS内联-spec-v1.md) | 预览 DOM 快照按原始元素匹配样式并内联到克隆树，写入 text/html + text/plain；local-file 图片为已知遗留。 |
| [已完成-动态壁纸与视频壁纸评估-spec-v1.md](已完成/已完成-动态壁纸与视频壁纸评估-spec-v1.md) | 动态壁纸（Ken Burns）已实现并尊重 reduce-motion；视频壁纸评估结论为不做（功耗/解码成本）。 |
| [已完成-管理端双平台运营看板-方案-v1.md](已完成/已完成-管理端双平台运营看板-方案-v1.md) | 管理台「平台运营」页：桌面/Web/未打标构成、趋势、24×7 热度、会话明细与在线 presence；接口已落地。 |
| [已完成-网关协议转换与failover-spec-v1.md](已完成/已完成-网关协议转换与failover-spec-v1.md) | Anthropic↔OpenAI 协议转换、建连超时、同协议上游 failover；protocol-convert-smoke 12 项。 |
| [已完成-审计脱敏与审批版本联动-方案-v1.md](已完成/已完成-审计脱敏与审批版本联动-方案-v1.md) | 审计写入唯一入口机械脱敏 + 键集游标分页；policyVersion 变化清空会话级 allow 规则。 |
| [已完成-发布编辑与更新日志渲染-spec-v1.md](已完成/已完成-发布编辑与更新日志渲染-spec-v1.md) | 管理台发布可编辑（release notes）；门户更新日志与 /download 下载页支持 Markdown 子集渲染，XSS 安全。 |

### 此前归档

| 文档 | 内容 |
| --- | --- |
| [已完成-data-directory-contract.md](已完成/已完成-data-directory-contract.md) | **用户数据目录契约**：唯一所有者、用户级/工作区级边界、可覆盖项、失败语义、有意保留清单 |
| [已完成-interface-mode.md](已完成/已完成-interface-mode.md) | **界面模式（编程 / 办公 / 审查）契约**：状态所有者、全部入口、收敛判据与逐文件归属、分段控件唯一实现、验收场景 |
| [已完成-移除首次引导页.md](已完成/已完成-移除首次引导页.md) | **首次引导页移除**：职业问卷 + Claude 迁移向导整体删除后的产品规则、保留清单、验收场景 |
| [已完成-appearance-background-theme.md](已完成/已完成-appearance-background-theme.md) | **背景主题契约**：主区域背景层、模糊/覆盖色参数、渲染契约与验收场景 |
| [已完成-model-governance-and-dev-mode.md](已完成/已完成-model-governance-and-dev-mode.md) | **模型治理契约**：本地模型配置的开发者模式隐藏策略（连点版本号 7 下）、企业目录即白名单 |
| [已完成-model-provider-catalog-pull.md](已完成/已完成-model-provider-catalog-pull.md) | **模型目录拉取契约**：一键拉取 `/models` 的 host 侧执行边界、URL/鉴权策略、勾选与批量添加语义 |
| [已完成-feedback-module.md](已完成/已完成-feedback-module.md) | **反馈 / 需求受理（FBK）契约**：客户端 wire 格式、公开段与鉴权段分工、报告人身份取令牌、红点与事件语义、附件字节直传 |
| [已完成-用户数据隔离-命名空间与切换.md](已完成/已完成-用户数据隔离-命名空间与切换.md) | **用户数据隔离**：按企业用户分命名空间（scope/marker/env 通道、切换时序）、凭据为何保持全局、零迁移口径与双用户验收 |
| [已完成-server-skill-delivery-plan.md](已完成/已完成-server-skill-delivery-plan.md) | **P2 技能下发实施计划**：目标、旧项目取舍、步骤、风险与验收 |
| [已完成-server-skill-sync.md](已完成/已完成-server-skill-sync.md) | **服务端技能同步契约**：状态所有者、同步时序、失败语义与验收场景 |
| [已完成-服务端接线-P3-Agent下发.md](已完成/已完成-服务端接线-P3-Agent下发.md) | **P3 Agent 下发开工计划**：server scope 物化、字段映射、发现层/precedence、同步器步骤、风险与验收 |
| [已完成-文档产出-规范-v1.md](已完成/已完成-文档产出-规范-v1.md) | **文档产出规范**：docx/xlsx 排版令牌唯一来源、样式表适配器、排版不变量与渲染验收 |
| [已完成-Markdown导出-方案-v2.md](已完成/已完成-Markdown导出-方案-v2.md) | **Markdown 导出方案**：PNG / PDF / DOCX 三格式，离屏渲染通道与状态 owner |
| [已完成-文件解析OCR-CAD-集成方案.md](已完成/已完成-文件解析OCR-CAD-集成方案.md) | **文件解析 / OCR / CAD 集成**：M1–M5 完成；含 OCR 下沉 office-engines、DWG 切 ACadSharp、拆三插件 |
| [已完成-OCR栈轻量化方案.md](已完成/已完成-OCR栈轻量化方案.md) | **OCR 栈轻量化**：推理下沉 office-engines Python（onnxruntime+numpy 最小 PP-OCR 管线），退役 Node OCR 栈 |
| [已完成-内网办公四件套-fork-spec.md](已完成/已完成-内网办公四件套-fork-spec.md) | **内网办公四件套 fork 与分发**：四件套 fork 进仓库、离线可用、三层能力边界；Phase 1/1.5/2 已实施 |
| [已完成-办公公式与字体管线-借入方案.md](已完成/已完成-办公公式与字体管线-借入方案.md) | **公式 OMML + CJK 字体管线借入**：LeAgent docgen 零件范围、office-engines 对接、P1–P5 全落地 |
| [已完成-审查板块-标准库自测报告.md](已完成/已完成-审查板块-标准库自测报告.md) | **标准引用自检实测报告**：用真实设计文件跑通取数+判定链路（含判定口径、逐条结论），修正白名单误删 77 条，登记数据与能力缺口 |
| [已完成-ZCode图标残留清理.md](已完成/已完成-ZCode图标残留清理.md) | ZCode 图标残留清理（2026-10-12） |
| [已完成-conversation-security-disclaimer.md](已完成/已完成-conversation-security-disclaimer.md) | 输入区涉密与 AI 免责提示：新建任务页与会话页底部固定合规提示 |
| [已完成-dwg-ocr-tools插件宿主启动失败修复.md](已完成/已完成-dwg-ocr-tools插件宿主启动失败修复.md) | dwg-tools / ocr-tools 插件宿主模式启动失败修复（2026-10-12） |
| [已完成-产品文档入口.md](已完成/已完成-产品文档入口.md) | 产品文档入口改服务端可配置地址，未配置时不再跳官方站 |
| [已完成-企业provider可见性与登录自愈-spec-v1.md](已完成/已完成-企业provider可见性与登录自愈-spec-v1.md) | 企业 provider 可见性与登录自愈：空供应商堆叠、无可用模型、退出后登录无响应 |
| [已完成-市场卡片样式优化.md](已完成/已完成-市场卡片样式优化.md) | 专家·技能市场卡片样式优化（仅视觉，不动信息架构） |
| [已完成-技能卡片使用入口.md](已完成/已完成-技能卡片使用入口.md) | 技能卡片「使用」入口与详情弹层动作接线 |
| [已完成-插件图标本地命中修复.md](已完成/已完成-插件图标本地命中修复.md) | 设置页插件图标绕过本地打包资产的解析修复 |
| [已完成-标准自检原文定位修复.md](已完成/已完成-标准自检原文定位修复.md) | 标准自检点击问题改为原件定位，不再退回提取正文 |
| [已完成-桌面悬浮球-已移除-spec-v1.md](已完成/已完成-桌面悬浮球-已移除-spec-v1.md) | 桌面悬浮球整体移除（透明球窗、动作面板、Ctrl/Cmd+Shift+B） |
| [已完成-模型选择器精简.md](已完成/已完成-模型选择器精简.md) | 聊天模型选择器精简为单来源平铺，移除「管理模型」入口 |
| [已完成-web客户端Chrome109兼容基线-spec-v1.md](已完成/已完成-web客户端Chrome109兼容基线-spec-v1.md) | Web 客户端 Chromium 109 兼容基线：toSorted 替换、oklch/color-mix 降级与回归验证 |

## 产品站点（官网 + 说明书）

面向使用者与管理员的**离线静态站点**，存放在仓库根目录的 [`portal/`](../portal/)，**单独构建 Docker 镜像**部署到内网服务器供用户查看，与 `server/` 的服务端镜像互相独立：

| 入口                                                          | 内容                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| [`portal/index.html`](../portal/index.html)                   | **官网首页**：产品定位、核心能力、本仓特有、三步部署         |
| [`portal/changelog.html`](../portal/changelog.html)           | **更新日志**：自 v3.14.0 起维护                              |
| [`portal/manual/index.html`](../portal/manual/index.html)     | **说明书首页**：章节导航与阅读建议，双击即可离线打开         |
| [`portal/manual/AUTHORING.md`](../portal/manual/AUTHORING.md) | **编写规范**：产品名与路径口径、不收录项、事实纪律、页面结构 |

说明书覆盖章节：开始使用（4 页）、核心功能（12 页）、扩展体系（5 页）、本仓特有功能（5 页）、内网服务端（3 页）、帮助（4 页），共 34 页（含「关于本说明书」）。

- 说明书内容源是 `portal/manual/pages/*.md`，HTML 由 `node portal/manual/build.mjs` 生成（零依赖，仅需 Node）。
- 口径检查用 `node portal/manual/check.mjs`：站内链接可达性、无外链、无禁用内容、无用户级 `~/.zcode` 路径。
- 产物与浏览器渲染校验用 `node portal/manual/verify-html.mjs` 与 `node portal/manual/smoke-render.mjs`。
- 镜像构建与内网部署、两站互链与品牌口径见 [`portal/README.md`](../portal/README.md)。

## 说明

- 归类依据：**以源码核实为准**（不只看文档自述），并已同步修正文档内过期的状态语句；逐项判定见下表「状态依据」。
- 本目录的改名与链接修复：`docs/README.md` 索引、文档间相对链接、以及代码注释中引用的 `docs/*.md` 路径均已同步更新。
- `docs/审查板块原始数据/`：审查板块的原始数据与审计记录（标准清单、测试文档、实测脚本），非方案文档，未纳入状态归类。
- `portal/`（仓库根目录）：**产品站点（官网 + 说明书离线站点）**，见上方「产品站点」一节；它是面向使用者的改写产物，不是状态归类对象，也不参与本仓构建门禁，单独构建镜像部署。
- 仓库根目录的既有文档各司其职，不迁入此处：`AGENTS.md`（编码代理规则）、`DESIGN.md`（UI 设计系统）、`CONTEXT.md`（插件商店领域词汇）、`README.md`（面向使用者的说明）、`NOTICE.md` / `THIRD-PARTY-NOTICES.md`（合规声明）。
- `knip.json` 已将 `docs/**` 排除在未使用依赖检查之外，本目录不参与构建与打包。
- `server/` 是从旧独立项目 Reactor-Desktop 搬来的**服务端独立 pnpm workspace**：它自带 README 与 AGENTS.md，不在本仓 `pnpm-workspace.yaml` 内，也不参与本仓 lint / fmt / 架构门禁。

## 状态依据

| 文档                          | 判定   | 依据（源码/提交核实）                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REACTOR-REBRAND-PLAN          | 部分完成 | P1–P4 主体已完成（2026-11-24 复核，以各节 `> 状态：` 为准；文档 checklist 的 `[ ]` 严重滞后不可作验收依据）。`dmg_background.png` 已于 2026-10-12 去除 ZCode 字样；仍待：发布元数据 homepage/author 的 `example.com` 占位、Logo 矢量源（缺素材）；P5 插件市场 CDN 自建、反馈/社群链接。`REACTOR_*` 主名经决策不做                                                                                 |
| 服务端接线-方案-v1            | 部分完成 | P1–P3 已实现（`reactorServerService` 等）；**P4 端侧接线已完成（2026-09-30）**，详见 P4 文档 §15/§17。剩余仅真机验收 A1–D13                                                                                                                                                                                                                                                                                                        |
| 服务端接线-P4                 | 部分完成 | 端侧接线全部完成（2026-09-30 + 2026-10-08）：`postAuditBatch` + `IReactorServerService` 扩展 + `node.ts` 用量事实源、策略缓存、两道闸、设置页用量与策略简报；**tool_call/approval/policy_block 上行已补（洞②）**。真机服务端半边 30/30，桌面半边 A1–D13 未执行；模式天花板干预已按 2026-10-13 决策移除                                                                                        |
| 审查板块-方案-v1              | 部分完成 | M1/M2/M3a–c/M4b 已落地，M1b 读文件底座已超出文档记录（`parse_document` 默认启用 + `Read` fail-fast 指路）；真未做：「以库审文」企业知识库（本期不做）、图纸类视觉自检（另案）、Excel 双模板导入                                                                                                                                                                                                                              |
| 审查板块-流程问题清单         | 部分完成 | 缺陷清单性质；13 条中 8 条全修 + 1 条半修（P2-2 代码侧已做、数据待补）+ 1 条载体已移除（P2-3 `review-batch`）+ 1 条已收口（P2-4 按 `sourcePath` 限定、保留 `needsApproval`）；仍开放 P3-1 快照生命周期、S-1 凭据密钥口径                                                                                                                                                                                              |
| 专家技能市场-方案-v1          | 部分完成 | M1 已实现；M2 部分已实现（召唤专家、SKILL.md 预览+附件清单、技能套件整套安装）；明确不做统计卡/触发统计、专家团/SkillHub（服务端无 API）；M3 使用案例未做（需服务端补字段）                                                                                                                                                                                                                                                 |
| file-tools拆三插件方案        | 已完成 | 已收口并真机验收（2026-09-30，2026-10-10 补全安装包清单）：三包 build 全过 + 三份 stdio 冒烟 E2E-OK（file-tools 恰 7 工具、dwg 真图 36 条标准引用、ocr 实跑 PP-OCR）；两插件补 `mcpServers`、dwg-sidecar 归 dwg-tools、SEA 按声明采集 `assets`；MCP 面板 ocr/dwg 启动失败已修（cwd 回落插件根，待真机复核）。已知局限：远端 anydoc/canvas 资产空壳、sidecar 仅 win32-x64                                     |
| PDF阅读器-论文模式            | 部分完成 | P0a/P0b 已落地并修复（2026-09-30，四页签补齐）；2026-10-08 真机确认大纲 72 条真实层级、插图/公式诚实空态、引文无参考文献时禁用。**仍未做：缩略图/搜索、`pdfResearchStore`/`ResearchPanel`/「总结论文」、加密件 UI 错误态、截图/框选（P1/P2）**                                                                                                                                                                |
| GenUI-消息体-最小内核         | 部分完成 | P0 最小内核已落地并修复（2026-09-30）：动作回传改走会话内插入通道并带 `workspaceIdentity`、树槽位 key 改用身份 key；**patch 合并已实现（工具卡按 `target_tree_call_id` 幂等合并），`GenUiInline.tsx` 已因零引用删除**；仍未做：Table/Chart 等 P1 扩展节点、导出、调试开关、i18n、JSON Schema 文件、节点数上限校验                                                                                                  |
| brand/README                  | 部分完成 | 标记为「原子 + R」方形标记（2026-11-03）；应用图标全套、启动页/About 内嵌标记、Z.AI provider 图标、macOS dmg 背景去品牌字样均已完成；**待补：矢量源 SVG、字标组件、托盘简化图标、单色/反白版本**                                                                                                                                                                                                                               |
| data-directory-contract       | 已完成 | `USER_DATA_DIR_NAME` 收口，遗留项已收口                                                                                                                                                                                                                                                                                                                                                                                      |
| interface-mode                | 已完成 | 三档 `interfaceMode` + 三个派生 hook 均在 `useInterfaceMode.ts` 落地                                                                                                                                                                                                                                                                                                                 |
| appearance-background-theme   | 已完成 | 主体落地；§5「未做」为明确的后续方向，不阻塞契约                                                                                                                                                                                                                                                                                                                                                                             |
| model-governance-and-dev-mode | 已完成 | 文档自述两条策略已落地，源码核实一致                                                                                                                                                                                                                                                                                                                                                                                         |
| model-provider-catalog-pull   | 已完成 | 契约性质，`providerModelCatalog.ts` 已实现                                                                                                                                                                                                                                                                                                                                                                                   |
| feedback-module               | 已完成 | 客户端 + `server/src/feedback/**` 闭环已实现                                                                                                                                                                                                                                                                                                                                                                                 |
| server-skill-delivery-plan    | 已完成 | 文档自述「已实施」，`serverSkillSyncService.ts` 核实一致                                                                                                                                                                                                                                                                                                                                                                     |
| server-skill-sync             | 已完成 | P2 全部落地，`packages/services/src/server-skills/**` 核实一致                                                                                                                                                                                                                                                                                                                                                               |
| 服务端接线-P3-Agent下发       | 已完成 | 9 个实施步骤全部在源码落地（`server-agents/**`、`useServerAgentSync.ts`、企业专家 i18n）                                                                                                                                                                                                                                                                                                                                     |
| 文档产出-规范-v1              | 已完成 | `document-style.ts` + `docxStyle.ts` 已生效，规范被 `9fe99a3` 等提交引用                                                                                                                                                                                                                                                                                                                                                     |
| Markdown导出-方案-v2          | 已完成 | 三格式随 `1493228` 发布（`desktopMarkdownExport.ts`、`markdownToDocx.ts`），文档自述「实现中」已过期                                                                                                                                                                                                                                                                                                                         |
| 文件解析OCR-CAD-集成方案      | 已完成 | M1–M5 完成（文档自述）；后续演进（OCR 下沉、三插件）另见对应文档                                                                                                                                                                                                                                                                                                                                                             |
| OCR栈轻量化方案               | 已完成 | `office_skill_lib/ocr.py` 落地，file-tools staging 已删 onnxruntime/ocr-models（`68ec34d`）；文档自述「待评审」已过期                                                                                                                                                                                                                                                                                                        |
| 内网办公四件套-fork-spec      | 已完成 | Phase 1/1.5/2 已实施，验收记录 §7.6 齐全                                                                                                                                                                                                                                                                                                                                                                                     |
| 办公公式与字体管线-借入方案   | 已完成 | P1–P5 全部 ✅（`omml.py`、`skill_fonts.py`、`insert_math.py`）；文档自述「待评审」已过期                                                                                                                                                                                                                                                                                                                                     |
| 审查板块-标准库自测报告       | 已完成 | 实测报告性质，结论已定稿                                                                                                                                                                                                                                                                                                                                                                                                     |

### 2026-11-27 复核依据（本轮归档）

| 文档 | 判定 | 依据（当前树） |
| --- | --- | --- |
| 管理台与用户面端口分离 | 已完成 | `identity/config.ts` 的 `adminPort` / `REACTOR_IDENTITY_ADMIN_PORT`、`identity/server.ts` 双 app 与 `adminSurface`、`scripts/port-separation-smoke.mjs` |
| 模型能力自动检测 | 已完成 | `gateway/model-capabilities.ts`（`inferFeatures` / `probeToolsSupport`）、`admin-routes.ts` 的 `probe-features` 与 `featureSource`、管理台探测按钮 |
| 初始密码与强制改密 | 已完成 | `identity/users.ts` 的 `must_change_password`、`/auth/change-password`、`ForcePasswordChangeDialog.tsx`、`Root.tsx` 挂载、`reactorServerService.changePassword` |
| 编程模式权限 | 已完成 | `interface-mode/repo.ts` + `routes.ts`、`desktopPolicy.ts` 的 `allowedInterfaceModes`、`DraftInterfaceModeToggle.tsx` 过滤、管理台 `InterfaceModePolicy.tsx`、`interface-mode-smoke.mjs` |
| 设置页-账号分区 | 已完成 | `packages/ui/src/settings/account/**`（Profile/Org/Quota/ForcePassword/accountCapabilityProjection）、`SettingsPage` 分区导航 |
| 额度分配 | 已完成 | `gateway/quota-gate.ts`、`metering/*`、`AccountQuotaCard.tsx`、`server/scripts/quota-smoke.ts`；P5 为文档明示的可选后续 |
| 网关模型能力同步桌面端 | 已完成 | `reactorServerService.ts` 的 `syncModels` / `reconcileProviderModels`、`gatewayModelConfig.ts`、`gatewayModelConfig.test.ts` |
| 我的空间 | 已完成 | `packages/server/src/user-space/**`、`user-workspace.ts`（1GB 配额）、`packages/ui/src/my-space/**`（容量/回收站/分享/预览） |
| file-tools拆三插件 | 已完成 | 三份 `plugin.json` 均有 `mcpServers`；三包 `smoke-stdio.mjs`；`file-tools-plugin/tools` 已无 dwg-sidecar；SEA 资产采集脚本已覆盖 |
| 隐藏远程连接入口 | 已完成 | `ChatEmptyState.tsx` 的 `showRemoteConnectionMenuEntry = false`，远程 tab 恢复逻辑未改 |
| 壁纸调色板与弹簧动效 | 已完成 | `backgroundTheme.ts` 的 `WallpaperPalette` / `applyWallpaperPalette`、`styles.css` 的 `--ease-spring-gentle`；文档附 CDP 实测表 |
| 壁纸交叉淡入与场景模糊 | 已完成 | `backgroundTheme.ts` 的 `data-app-background-fading` / `--app-background-prev-image`、`styles.css` 的 `--app-background-scene-blur` |
| 外观设置收口 | 已完成 | `AccentColorSection` 零引用且文件已删；`BackgroundThemeSection.tsx` 的 wheel → `scrollLeft` 映射与细滚动条 |
| 外观主题设置布局改造 | 已完成 | `BackgroundThemeSection.tsx` 的 88×120 胶囊卡、`grid-cols-3` 参数卡、两列强调色；强调色清单后被「外观设置收口」删除 |
| 背景主题作用域与设置分区调整 | 已完成 | `WorkspaceShellLayout.tsx` 的 `data-app-background-primary`、`styles.css` 主内容区作用域与 `:has([data-responsive-browser-mode="active"])` 场景模糊 |
| 全局文件拖入 | 已完成 | `WorkspaceShellLayout.tsx` 根容器 `dragover`/`drop` 兜底；文档明示「任意位置落附件」不在本期 |
| Windows-IME焦点恢复 | 已完成 | `lib/windowsImeFocusRecovery.ts` + `LexicalChatInput.tsx` 的 `WindowsImeFocusRecoveryPlugin` |
| 富文本复制-CSS内联 | 已完成 | `lib/richClipboardHtml.ts`（`buildRichClipboardContent` / `writeRichClipboard`）+ `useMarkdownExport.ts` |
| 动态壁纸与视频壁纸评估 | 已完成 | `backgroundTheme.ts` 的 `motion`、设置开关 `background-motion-switch`、`styles.css` 的 motion/reduce-motion；视频壁纸结论为不做 |
| 管理端双平台运营看板 | 已完成 | `server/src/metrics/routes.ts` 的 overview/series/heatmap/presence/sessions、管理台 `PlatformOps.tsx` + `platform-ops.ts` |
| 网关协议转换与failover | 已完成 | `gateway/proxy.ts` 的 failover 链、`gateway/registry.ts` 候选链、`scripts/protocol-convert-smoke.mjs` |
| 审计脱敏与审批版本联动 | 已完成 | `audit/sanitize.ts` 在 `repo.ts` 两处写入点调用；`repo.ts` 的 `(ts,id)` 游标；CLI `core/src/permission/service.ts` 的 `invalidateSessionRulesOnPolicyChange` |
| 发布编辑与更新日志渲染 | 已完成 | 管理台 `SoftwareUpdates.tsx`（release notes 编辑）；`server/src/updates/download-page.ts` 的 `renderNotes`；`portal/changelog.html` Markdown 子集渲染 |

### 2026-11-27 复核发现的回退与遗留

- **上游合并回退**：`2c0fc9dd`（2026-11-12，以上游 v3.18.0 为基准）移除了 `f27de3ba`（2026-10-20）落地的一批桌面壳层定制：`app.setLoginItemSettings`、`flashFrame` / `dock.bounce`、`fileAssociations` / `open-file`、`startEventLoopLagMonitor` 装配、`createQuickInputWindow` 装配、`InjectComposerText/Attachment` main 生产者、`isTrustedAppRendererUrl`、`data-startup-theme`。对应文档已改注「部分完成/未完成」。
- **host 生命周期 F2**：当前 `desktopHostProcess.ts:772` 的 exit 处理只清理 map/广播，不再 `webContents.reload()`；F1/F3 仍在。
- **设置页弹窗化**：`SettingsPage.tsx` 无 Escape keydown 监听；其余弹窗行为已 CDP 实测。
- **WeKnora**：网页集成已退役（2026-11-30）。WeKnora 仅作为公共知识库，通过其内置 MCP 端点供 Agent 调用；桌面端改为第一方本地知识库（复用 sidecar + 本地网关）。见 `未完成/未完成-知识库-本地优先-v2.md`。
- **桌面 Office 编辑器**：当前树无 `DocumentEditService` / GenOffice 子进程，按用户决策标记为已取消。
